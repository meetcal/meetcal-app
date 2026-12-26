import React from "react";
import { act, create } from "react-test-renderer";

import { useNameSearch } from "@/hooks/useNameSearch";
import { NAME_SEARCH_DEBOUNCE_MS } from "@/lib/athlete-name-search";
import { isNetworkAvailable, onReconnect, watchNetworkStatus } from "@/lib/networkUtils";
import { deferred } from "@/test-support/async";

const mockAttempted = <A,>(work: () => Promise<A>) => jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(work);
const mockSearch = jest.fn<Promise<string[]>, [string]>();
jest.mock("@/lib/api/results-api", () => ({
  athleteSearch: (query: string) => mockAttempted(async () => ({ suggestions: await mockSearch(query) })),
}));
jest.mock("@/lib/networkUtils", () => ({
  isNetworkAvailable: jest.fn(),
  onReconnect: jest.fn(),
  watchNetworkStatus: jest.fn(),
}));

const mockIsNetworkAvailable = jest.mocked(isNetworkAvailable);

let answers = new Map<string, ReturnType<typeof deferred<string[]>>>();
let reconnect: (() => void) | null = null;
let setConnected: (isConnected: boolean) => void = () => {};
let hook!: ReturnType<typeof useNameSearch>;
let tree!: ReturnType<typeof create>;
const onAnswer = jest.fn();

function Harness({ limit }: { limit?: number }) {
  const value = useNameSearch({ limit, onAnswer });
  React.useEffect(() => {
    hook = value;
  });
  return null;
}

function mount(limit?: number) {
  act(() => {
    tree = create(<Harness limit={limit} />);
  });
}

function type(text: string) {
  act(() => {
    hook.onQueryChange(text);
  });
}

async function pauseTyping() {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(NAME_SEARCH_DEBOUNCE_MS);
  });
}

async function ask(text: string) {
  type(text);
  await pauseTyping();
}

async function settle(query: string, outcome: string[] | Error) {
  const answer = answers.get(query);
  if (!answer) throw new Error(`no request for ${query}`);
  await act(async () => {
    if (outcome instanceof Error) answer.reject(outcome);
    else answer.resolve(outcome);
  });
}

beforeEach(() => {
  jest.useFakeTimers();
  answers = new Map();
  reconnect = null;
  onAnswer.mockClear();
  mockSearch.mockReset();
  mockSearch.mockImplementation((query) => {
    const answer = deferred<string[]>();
    answers.set(query, answer);
    return answer.promise;
  });
  mockIsNetworkAvailable.mockResolvedValue(true);
  jest.mocked(onReconnect).mockImplementation((retry) => {
    reconnect = retry;
    return () => {
      reconnect = null;
    };
  });
  jest.mocked(watchNetworkStatus).mockImplementation((listener) => {
    setConnected = listener;
    return () => {};
  });
  mount();
});

afterEach(() => {
  act(() => {
    tree.unmount();
  });
  jest.useRealTimers();
});

it("sends one request per typing pause, not per keystroke", async () => {
  for (const text of ["joh", "john", "john ", "john s", "john sm"]) type(text);
  expect(mockSearch).not.toHaveBeenCalled();
  await pauseTyping();
  expect(mockSearch.mock.calls).toEqual([["john sm"]]);
});

it("starts at three letters", async () => {
  expect(hook.status).toBe("idle");
  await ask(" le ");
  expect(hook.status).toBe("too-short");
  expect(mockSearch).not.toHaveBeenCalled();

  type("lee");
  expect(hook.status).toBe("loading");
  await pauseTyping();
  expect(mockSearch).toHaveBeenCalledWith("lee");
  await settle("lee", ["Ann Lee"]);
  expect(hook).toMatchObject({ status: "results", names: ["Ann Lee"] });
  expect(onAnswer.mock.calls).toEqual([["lee", ["Ann Lee"]]]);
});

it("keeps the shown names while the next search loads, and empties them below three letters", async () => {
  await ask("john");
  await settle("john", ["John Smith"]);
  type("john s");
  expect(hook).toMatchObject({ status: "loading", names: ["John Smith"] });
  type("jo");
  expect(hook).toMatchObject({ status: "too-short", names: [] });
  type("");
  expect(hook.status).toBe("idle");
});

it("answers no more names than the limit", async () => {
  act(() => {
    tree.unmount();
  });
  mount(2);
  await ask("john");
  await settle("john", ["John A", "John B", "John C"]);
  expect(hook.names).toEqual(["John A", "John B"]);
});

it("ignores an answer and a failure for a query the user has typed past", async () => {
  await ask("john");
  await ask("john smi");
  await ask("john smit");

  await settle("john", new Error("timeout"));
  expect(hook.status).toBe("loading");

  await settle("john smit", ["John Smith"]);
  await settle("john smi", ["John Smiley"]);
  expect(hook).toMatchObject({ status: "results", names: ["John Smith"] });
  expect(onAnswer).toHaveBeenCalledTimes(1);
});

it("drops a search that is cancelled or unmounted, before and after its request", async () => {
  await ask("john");
  act(() => {
    hook.cancelSearch();
  });
  await settle("john", ["John Smith"]);
  expect(hook).toMatchObject({ status: "idle", names: [] });

  type("jane");
  act(() => {
    hook.cancelSearch();
  });
  await pauseTyping();
  type("jill");
  act(() => {
    tree.unmount();
  });
  await pauseTyping();
  expect(mockSearch).toHaveBeenCalledTimes(1);
  mount();
});

it("says a search failed, and asks again when the network returns", async () => {
  await ask("john");
  await settle("john", new Error("timeout"));
  expect(hook).toMatchObject({ status: "failed", names: [] });

  act(() => reconnect?.());
  await pauseTyping();
  await settle("john", ["John Smith"]);
  expect(hook).toMatchObject({ status: "results", names: ["John Smith"] });
  expect(reconnect).toBeNull();
});

it("asks nothing while offline, and asks when the network returns", async () => {
  mockIsNetworkAvailable.mockResolvedValue(false);
  await ask("john");
  expect(hook.status).toBe("offline");
  expect(mockSearch).not.toHaveBeenCalled();

  mockIsNetworkAvailable.mockResolvedValue(true);
  act(() => reconnect?.());
  await pauseTyping();
  await settle("john", ["John Smith"]);
  expect(hook.status).toBe("results");
});

it("keeps asking for a name while offline, since there is no search to retry", async () => {
  act(() => setConnected(false));
  expect(hook.status).toBe("idle");
  await ask("jo");
  expect(hook.status).toBe("too-short");
});

it("calls a failed search offline once the connection drops, and keeps results already found", async () => {
  await ask("jane");
  await settle("jane", new Error("timeout"));
  act(() => setConnected(false));
  expect(hook.status).toBe("offline");
  act(() => setConnected(true));

  await ask("john");
  await settle("john", ["John Smith"]);
  act(() => setConnected(false));
  expect(hook).toMatchObject({ status: "results", names: ["John Smith"] });
});

it("says a search failed, and reports it, when handing over the answer hits a bug", async () => {
  const reported = jest.spyOn(console, "error").mockImplementation(() => {});
  const bug = new TypeError("not a function");
  onAnswer.mockImplementationOnce(() => {
    throw bug;
  });
  await ask("john");
  await settle("john", ["John Smith"]);
  expect(hook).toMatchObject({ status: "failed", names: [] });
  expect(reported).toHaveBeenCalledWith("Searching athletes by name hit a bug", bug);
  reported.mockRestore();
});

it("logs why a search failed", async () => {
  const reported = jest.spyOn(console, "error").mockImplementation(() => {});
  await ask("john");
  await settle("john", new Error("timeout"));
  expect(reported).toHaveBeenCalledWith("Error searching athletes by name:", new Error("timeout"));
  reported.mockRestore();
});
