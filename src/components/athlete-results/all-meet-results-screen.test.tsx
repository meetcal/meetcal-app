import React from "react";
import { FlatList, TextInput } from "react-native";
import { act, create } from "react-test-renderer";
import AllMeetResultsScreen from "@/app/comp-data/all-meet-results";
import { NAME_SEARCH_DEBOUNCE_MS } from "@/lib/athlete-name-search";
import { RECONNECT_REFETCH_JITTER_MAX_MS } from "@/lib/networkUtils";
import { posthog } from "@/lib/posthog";
import { dropAndRestoreConnection, setConnected } from "@/test-support/network";

jest.mock("@/components/ui/SubscriptionGate", () => jest.requireActual("@/test-support/open-subscription-gate"));
jest.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  useRouter: () => ({ push: jest.fn() }),
}));
jest.mock("@/lib/posthog", () => ({ posthog: { capture: jest.fn() } }));
const mockAttempted = <A,>(work: () => Promise<A>) => jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(work);
const mockSearch = jest.fn<Promise<string[]>, [string]>();
jest.mock("@/lib/api/results-api", () => ({
  athleteSearch: (query: string) => mockAttempted(async () => ({ suggestions: await mockSearch(query) })),
}));


let tree!: ReturnType<typeof create>;

async function render(): Promise<void> {
  await act(async () => {
    tree = create(<AllMeetResultsScreen />);
  });
}

async function type(text: string): Promise<void> {
  await act(async () => {
    tree.root.findByType(TextInput).props.onChangeText(text);
  });
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  jest.useFakeTimers();
  setConnected(true);
  mockSearch.mockReset();
});

afterEach(async () => {
  await act(async () => {
    tree.unmount();
  });
  jest.useRealTimers();
});

it("does not search again when the results re-render the screen", async () => {
  mockSearch.mockResolvedValue(["Jane Smith", "John Smith"]);
  await render();

  await type("Smith");
  await advance(NAME_SEARCH_DEBOUNCE_MS);
  expect(JSON.stringify(tree.toJSON())).toContain("John Smith");

  await advance(NAME_SEARCH_DEBOUNCE_MS * 4);
  expect(mockSearch).toHaveBeenCalledTimes(1);

  await type("Smithe");
  await advance(NAME_SEARCH_DEBOUNCE_MS);
  expect(mockSearch).toHaveBeenCalledTimes(2);
  expect(mockSearch).toHaveBeenLastCalledWith("Smithe");
});

it("hides the previous list as soon as the query is edited", async () => {
  mockSearch.mockResolvedValue(["Jane Smith"]);
  await render();

  await type("smith");
  await advance(NAME_SEARCH_DEBOUNCE_MS);
  expect(JSON.stringify(tree.toJSON())).toContain("Jane Smith");

  await type("jones");
  const rendered = JSON.stringify(tree.toJSON());
  expect(rendered).not.toContain("Jane Smith");
  expect(rendered).toContain("Searching...");
});

it("drops the previous results when the query is shortened below 3 characters", async () => {
  mockSearch.mockResolvedValue(["Jane Smith"]);
  await render();

  await type("smith");
  await advance(NAME_SEARCH_DEBOUNCE_MS);
  expect(JSON.stringify(tree.toJSON())).toContain("Jane Smith");

  await type("sm");
  await advance(NAME_SEARCH_DEBOUNCE_MS);

  const rendered = JSON.stringify(tree.toJSON());
  expect(rendered).not.toContain("Jane Smith");
  expect(rendered).toContain("Type at Least");
  expect(mockSearch).toHaveBeenCalledTimes(1);
});

it("shows the spinner, not the previous list, while a new query is searching", async () => {
  let resolveSecond!: (names: string[]) => void;
  mockSearch
    .mockResolvedValueOnce(["Jane Smith"])
    .mockReturnValueOnce(new Promise((resolve) => { resolveSecond = resolve; }));
  await render();

  await type("smith");
  await advance(NAME_SEARCH_DEBOUNCE_MS);
  await type("jones");
  await advance(NAME_SEARCH_DEBOUNCE_MS);

  let rendered = JSON.stringify(tree.toJSON());
  expect(rendered).not.toContain("Jane Smith");
  expect(rendered).toContain("Searching...");

  await act(async () => {
    resolveSecond(["Ann Jones"]);
  });
  rendered = JSON.stringify(tree.toJSON());
  expect(rendered).toContain("Ann Jones");
});

it("lets the first tap on a result reach the row while the keyboard is up", async () => {
  mockSearch.mockResolvedValue(["Jane Smith"]);
  await render();
  await type("smith");
  await advance(NAME_SEARCH_DEBOUNCE_MS);

  const list = tree.root.findByType(FlatList);
  expect(list.props.keyboardShouldPersistTaps).toBe("handled");
  expect(list.props.keyboardDismissMode).toBe("on-drag");
});

it("runs a search typed offline once the connection returns, and says nothing was found only then", async () => {
  mockSearch.mockResolvedValue([]);
  setConnected(false);
  await render();

  await type("Smith");
  await advance(NAME_SEARCH_DEBOUNCE_MS);
  expect(JSON.stringify(tree.toJSON())).toContain("Offline");

  await act(async () => dropAndRestoreConnection());
  expect(mockSearch).not.toHaveBeenCalled();
  expect(JSON.stringify(tree.toJSON())).not.toContain("No Athletes Found");

  await advance(RECONNECT_REFETCH_JITTER_MAX_MS);
  await advance(NAME_SEARCH_DEBOUNCE_MS);
  expect(mockSearch).toHaveBeenCalledTimes(1);
  expect(mockSearch).toHaveBeenCalledWith("Smith");
  expect(JSON.stringify(tree.toJSON())).toContain("No Athletes Found");
});

it("tries a failed search again after a lost connection returns", async () => {
  const error = jest.spyOn(console, "error").mockImplementation(() => {});
  mockSearch.mockRejectedValueOnce(new Error("network down")).mockResolvedValueOnce(["Jane Smith"]);
  await render();

  await type("Smith");
  await advance(NAME_SEARCH_DEBOUNCE_MS);
  expect(JSON.stringify(tree.toJSON())).toContain("Couldn't Load the Athlete List");

  await act(async () => dropAndRestoreConnection());
  await advance(RECONNECT_REFETCH_JITTER_MAX_MS);
  await advance(NAME_SEARCH_DEBOUNCE_MS);
  expect(JSON.stringify(tree.toJSON())).toContain("Jane Smith");
  error.mockRestore();
});

it("does not repeat an answered search when the connection returns", async () => {
  mockSearch.mockResolvedValue([]);
  await render();

  await type("Smith");
  await advance(NAME_SEARCH_DEBOUNCE_MS);
  await act(async () => dropAndRestoreConnection());
  await advance(RECONNECT_REFETCH_JITTER_MAX_MS);
  await advance(NAME_SEARCH_DEBOUNCE_MS);

  expect(mockSearch).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(tree.toJSON())).toContain("No Athletes Found");
});

it("tells analytics how many lifters a search found and that one was opened, never who", async () => {
  mockSearch.mockResolvedValue(["Jane Smith"]);
  await render();
  await type("smith");
  await advance(NAME_SEARCH_DEBOUNCE_MS);
  await act(async () => {
    const list = tree.root.findByType(FlatList);
    list.props.renderItem({ item: "Jane Smith" }).props.onPress();
  });
  const events = jest.mocked(posthog.capture).mock.calls;
  expect(events).toContainEqual(["athlete_history_searched", { results_count: 1 }]);
  expect(events).toContainEqual(["athlete_history_viewed"]);
  expect(JSON.stringify(events)).not.toMatch(/smith/i);
});
