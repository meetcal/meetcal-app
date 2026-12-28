import React, { useLayoutEffect } from "react";
import { act, create } from "react-test-renderer";

import { useMutableResource, type MutableResourceState } from "@/hooks/useMutableResource";
import { type ResourceCacheEntry } from "@/lib/data/mutable-resource";
import { promised } from "@/test-support/promising";
import { createPromisedResource } from "@/test-support/promised-resource";
import { flushEffects } from "@/test-support/async";

const mockReconnects = new Set<() => void>();
jest.mock("@/lib/networkUtils", () => ({
  ...jest.requireActual("@/test-support/mocked-network"),
  onReconnect: (retry: () => void) => {
    mockReconnects.add(retry);
    return () => mockReconnects.delete(retry);
  },
}));

const mockScreenTiming = jest.fn();
jest.mock("@/hooks/useScreenTiming", () => ({ useScreenTiming: (...report: unknown[]) => mockScreenTiming(...report) }));

type Rows = string[];
type Pending<T> = { settle: (value: T) => void; fail: (error: unknown) => void };

const stored = (data: Rows): ResourceCacheEntry<Rows> => ({ data, lastUpdatedAt: 1 });

function heldResource() {
  const loads: Pending<ResourceCacheEntry<Rows> | null>[] = [];
  const fetches: Pending<Rows>[] = [];
  const knownTags: (string | null)[] = [];
  const held = <T,>(queue: Pending<T>[]) => new Promise<T>((settle, fail) => void queue.push({ settle, fail }));
  const resource = createPromisedResource<Rows, [string]>({
    getKey: (name) => name,
    loadCached: () => held(loads),
    source: {
      kind: "tagged",
      fetch: async (knownTag) => {
        knownTags.push(knownTag);
        return { status: "fresh", data: await held(fetches), tag: null };
      },
      persist: async () => null,
    },
  });
  return { resource, loads, fetches, knownTags };
}

let state!: MutableResourceState<Rows>;
let warn: jest.SpyInstance;

beforeEach(() => {
  mockReconnects.clear();
  warn = jest.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

function open(resource: ReturnType<typeof heldResource>["resource"], first: string | null) {
  function Screen({ name }: { name: string | null }) {
    state = useMutableResource({ resource, params: name === null ? null : [name], initialData: [], screen: "meets" });
    return null;
  }
  let tree!: ReturnType<typeof create>;
  act(() => {
    tree = create(<Screen name={first} />);
  });
  const switchTo = (name: string | null) => act(() => tree.update(<Screen name={name} />));
  const closeNow = () => act(() => tree.unmount());
  return {
    switchTo,
    closeNow,
    show: async (name: string | null) => {
      switchTo(name);
      await flushEffects();
    },
    close: async () => {
      closeNow();
      await flushEffects();
    },
  };
}

function startRefresh(): Promise<boolean> {
  let refreshed = Promise.resolve(false);
  act(() => {
    refreshed = promised(state.refreshed);
  });
  return refreshed;
}

async function withoutAct<T>(work: () => Promise<T>): Promise<T> {
  const environment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const before = environment.IS_REACT_ACT_ENVIRONMENT;
  environment.IS_REACT_ACT_ENVIRONMENT = false;
  try {
    return await work();
  } finally {
    environment.IS_REACT_ACT_ENVIRONMENT = before;
  }
}

async function answer<T>(queue: Pending<T>[], reply: (next: Pending<T>) => void) {
  const next = queue.shift();
  if (!next) throw new Error("Nothing is waiting for an answer");
  await act(async () => reply(next));
  await flushEffects();
}

describe("returning to something shown before", () => {
  it("does not finish loading when a request from the earlier visit fails", async () => {
    const { resource, loads, fetches } = heldResource();
    const screen = open(resource, "a");
    await answer(loads, (load) => load.settle(null));
    await screen.show("b");
    await screen.show("a");

    await answer(fetches, (fetch) => fetch.fail(new Error("Offline")));

    expect(state).toMatchObject({ isInitialLoading: true, error: null, refreshError: null });
  });

  it("does not carry over that nothing was stored", async () => {
    const { resource, loads } = heldResource();
    const screen = open(resource, "a");
    await answer(loads, (load) => load.settle(null));
    expect(state.nothingStored).toBe(true);

    await screen.show("b");

    expect(state.nothingStored).toBe(false);
  });
});

describe("leaving while a request is running", () => {
  it("counts a refresh that fails after the screen moved on as done", async () => {
    const { resource, loads, fetches } = heldResource();
    const screen = open(resource, "a");
    await answer(loads, (load) => load.settle(stored(["a"])));
    const refreshed = startRefresh();
    screen.switchTo("b");

    await answer(fetches, (fetch) => fetch.fail(new Error("Offline")));

    await expect(refreshed).resolves.toBe(true);
    expect(state).toMatchObject({ data: [], error: null, refreshError: null });
  });

  it("counts a refresh as done when it fails between showing the next thing and cleaning up after the last", async () => {
    const { resource, loads, fetches } = heldResource();
    function Screen({ name }: { name: string }) {
      state = useMutableResource({ resource, params: [name], initialData: [] });
      useLayoutEffect(() => {
        if (name === "b") fetches.shift()?.fail(new Error("Offline"));
      }, [name]);
      return null;
    }
    let tree!: ReturnType<typeof create>;
    act(() => {
      tree = create(<Screen name="a" />);
    });
    await answer(loads, (load) => load.settle(stored(["a"])));
    const refreshed = startRefresh();

    const outcome = await withoutAct(() => {
      tree.update(<Screen name="b" />);
      return refreshed;
    });

    expect(outcome).toBe(true);
  });

  it("neither updates nor warns after the screen closed", async () => {
    const { resource, loads, fetches } = heldResource();
    const screen = open(resource, "a");
    await answer(loads, (load) => load.settle(stored(["a"])));
    const refreshed = startRefresh();
    screen.closeNow();

    await answer(fetches, (fetch) => fetch.fail(new Error("Offline")));

    await expect(refreshed).resolves.toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });

  it("stops listening for answers other screens get", async () => {
    const { resource } = heldResource();
    const unsubscribe = jest.fn();
    const screen = open({ ...resource, subscribe: () => unsubscribe }, "a");
    expect(unsubscribe).not.toHaveBeenCalled();

    screen.closeNow();

    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("does not ask the server for what a closed screen was still reading from storage", async () => {
    const { resource, loads, fetches } = heldResource();
    const screen = open(resource, "a");
    screen.closeNow();

    await answer(loads, (load) => load.settle(stored(["a"])));

    expect(fetches).toHaveLength(0);
  });

  it("does not ask the server for what it was still reading before it moved on", async () => {
    const { resource, loads, fetches } = heldResource();
    const screen = open(resource, "a");
    screen.switchTo("b");

    await answer(loads, (load) => load.settle(stored(["a"])));

    expect(fetches).toHaveLength(0);
    expect(state.data).toEqual([]);
  });
});

describe("a load that fails", () => {
  it("reports and logs the error storage threw, without asking the server", async () => {
    const { resource, loads, fetches } = heldResource();
    open(resource, "a");
    const disk = new Error("Storage is unreadable");

    await answer(loads, (load) => load.fail(disk));

    expect(state).toMatchObject({ error: "Storage is unreadable", isInitialLoading: false, isRefreshing: false });
    expect(warn.mock.calls[0]?.[1].error).toBe(disk);
    expect(fetches).toHaveLength(0);
  });

  it("shows a general message when what was thrown is not an error", async () => {
    const { resource, loads } = heldResource();
    open(resource, "a");

    await answer(loads, (load) => load.fail("closed"));

    expect(state.error).toBe("An error occurred");
  });
});

describe("a reconnect", () => {
  it("asks again in the background, clearing the error once it succeeds", async () => {
    const { resource, loads, fetches } = heldResource();
    open(resource, "a");
    await answer(loads, (load) => load.settle(null));
    await answer(fetches, (fetch) => fetch.fail(new Error("Offline")));
    expect(state).toMatchObject({ error: "Offline", isInitialLoading: false });

    await act(async () => mockReconnects.forEach((retry) => retry()));
    await flushEffects();
    expect(state).toMatchObject({ isRefreshing: true, isInitialLoading: false });
    await answer(loads, (load) => load.settle(null));
    await answer(fetches, (fetch) => fetch.settle(["a"]));

    expect(state).toMatchObject({ data: ["a"], error: null, isRefreshing: false, source: "network" });
  });
});

describe("refresh", () => {
  it("runs a saved refresh Effect against the resource on screen when it starts", async () => {
    const { resource, loads, fetches, knownTags } = heldResource();
    const screen = open(resource, null);
    const { refreshed } = state;
    await screen.show("b");
    await answer(loads, (load) => load.settle({ ...stored(["b"]), tag: "b1" }));
    await answer(fetches, (fetch) => fetch.fail(new Error("Offline")));
    expect(knownTags).toEqual(["b1"]);
    expect(state.refreshed).toBe(refreshed);

    let finished!: Promise<boolean>;
    act(() => {
      finished = promised(refreshed);
    });
    expect(knownTags).toEqual(["b1", "b1"]);
    await answer(fetches, (fetch) => fetch.settle(["new b"]));
    await expect(finished).resolves.toBe(true);
    expect(state.data).toEqual(["new b"]);
    await screen.close();
  });

  it("shows loading while nothing is on screen, and refreshing once something is", async () => {
    const { resource, loads, fetches } = heldResource();
    open(resource, "a");
    await answer(loads, (load) => load.settle(null));
    await answer(fetches, (fetch) => fetch.fail(new Error("Offline")));

    void startRefresh();
    expect(state).toMatchObject({ isInitialLoading: true, isRefreshing: false });
    await answer(loads, (load) => load.settle(null));
    await answer(fetches, (fetch) => fetch.settle(["a"]));

    void startRefresh();
    expect(state).toMatchObject({ isInitialLoading: false, isRefreshing: true, data: ["a"] });
  });

  it("asks with the stored copy's version when the first request failed", async () => {
    const { resource, loads, fetches, knownTags } = heldResource();
    open(resource, "a");
    await answer(loads, (load) => load.settle({ ...stored(["a"]), tag: "v1" }));
    await answer(fetches, (fetch) => fetch.fail(new Error("Offline")));

    void startRefresh();

    expect(knownTags).toEqual(["v1", "v1"]);
  });

  it("stays the same function when what is shown changes", async () => {
    const { resource } = heldResource();
    const screen = open(resource, "a");
    const { refresh, refreshed } = state;

    await screen.show("b");
    expect(state.refresh).toBe(refresh);
    expect(state.refreshed).toBe(refreshed);
    await screen.show(null);
    expect(state.refresh).toBe(refresh);
    expect(state.refreshed).toBe(refreshed);
    await expect(promised(refreshed)).resolves.toBe(true);
  });
});

describe("the screen timing report", () => {
  it("says where the data came from", async () => {
    const { resource, loads, fetches } = heldResource();
    open(resource, "a");
    expect(mockScreenTiming).toHaveBeenLastCalledWith("meets", { source: null, failed: false });
    await answer(loads, (load) => load.settle(stored(["a"])));
    expect(mockScreenTiming).toHaveBeenLastCalledWith("meets", { source: "cache", failed: false });
    await answer(fetches, (fetch) => fetch.settle(["b"]));
    expect(mockScreenTiming).toHaveBeenLastCalledWith("meets", { source: "network", failed: false });
  });

  it("says when a load failed with nothing to show", async () => {
    const { resource, loads, fetches } = heldResource();
    open(resource, "a");
    await answer(loads, (load) => load.settle(null));
    await answer(fetches, (fetch) => fetch.fail(new Error("Offline")));
    expect(mockScreenTiming).toHaveBeenLastCalledWith("meets", { source: null, failed: true });
  });
});
