import React from "react";
import { Animated, Pressable, ScrollView, Text } from "react-native";
import { act, type ReactTestRenderer } from "react-test-renderer";
import AttemptEstimatorScreen from "@/app/shared-screens/attempt-estimator";
import {
  fetchAthletesWithSession,
  fetchRecentAthleteHistoryForNames,
} from "@/lib/database/queries";
import { getAllCachedLiftingResultsForAthletes } from "@/lib/database/athlete-history-store";
import { getSessionAthletesFromMeetCache } from "@/lib/database/session-roster-cache";
import { isNetworkAvailable } from "@/lib/networkUtils";
import { flushEffects } from "@/test-support/async";
import { renderTree } from "@/test-support/render";

void [Animated, Pressable, ScrollView];

let mockParams = { meet: "test-meet", sessionNumber: "1", platform: "Red" };
jest.mock("@/components/ui/SubscriptionGate", () => jest.requireActual("@/test-support/open-subscription-gate"));
jest.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  useLocalSearchParams: () => mockParams,
}));
jest.mock("@/lib/database/session-roster-cache", () => ({
  getSessionAthletesFromMeetCache: jest.fn(async () => []),
  saveSessionAthletes: jest.fn(async () => {}),
}));
jest.mock("@/lib/database/athlete-history-store", () => ({
  getAllCachedLiftingResultsForAthletes: jest.fn(async () => ({})),
}));
jest.mock("@/lib/database/queries", () => ({
  fetchAthletesWithSession: jest.fn(),
  fetchRecentAthleteHistoryForNames: jest.fn(async () => []),
}));
jest.mock("@/lib/networkUtils", () => ({ isNetworkAvailable: jest.fn(async () => true) }));

const athlete = (name: string, number = 1) => ({
  memberId: name,
  name,
  age: 25,
  club: "Club",
  gender: "Men",
  weightClass: "89kg",
  entryTotal: 250,
  adaptive: false,
  session: { number, platform: "Red" as const },
});

function textOf(tree: ReactTestRenderer): string {
  return tree.root
    .findAllByType(Text)
    .map((node) => {
      const { children } = node.props as { children?: unknown };
      return Array.isArray(children) ? children.join("") : String(children ?? "");
    })
    .join("\n");
}

async function render(): Promise<ReactTestRenderer> {
  const tree = renderTree(<AttemptEstimatorScreen />);
  await flushEffects();
  return tree;
}

describe("attempt estimator states", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockParams = { meet: "test-meet", sessionNumber: "1", platform: "Red" };
    jest.mocked(isNetworkAvailable).mockResolvedValue(true);
    jest.mocked(getSessionAthletesFromMeetCache).mockResolvedValue([]);
    jest.mocked(getAllCachedLiftingResultsForAthletes).mockResolvedValue({});
  });

  it("shows cached estimates while the network refresh is still running", async () => {
    jest.mocked(getSessionAthletesFromMeetCache).mockResolvedValue([athlete("Cached Lifter")]);
    jest.mocked(fetchAthletesWithSession).mockReturnValue(new Promise(() => {}));

    const tree = await render();

    expect(textOf(tree)).toContain("Cached Lifter");
    expect(textOf(tree)).toContain("Refreshing");
    act(() => tree.unmount());
  });

  it("keeps cached estimates and says so when the refresh fails", async () => {
    jest.mocked(getSessionAthletesFromMeetCache).mockResolvedValue([athlete("Cached Lifter")]);
    jest.mocked(fetchAthletesWithSession).mockRejectedValue(new Error("timeout"));
    jest.spyOn(console, "error").mockImplementation(() => {});

    const tree = await render();

    expect(textOf(tree)).toContain("Cached Lifter");
    expect(textOf(tree)).toContain("Couldn't refresh");
    expect(textOf(tree)).not.toContain("Refreshing");
    act(() => tree.unmount());
  });

  it("shows an error with Retry when nothing is cached and the fetch fails", async () => {
    jest.mocked(fetchAthletesWithSession).mockRejectedValueOnce(new Error("timeout"));
    jest.spyOn(console, "error").mockImplementation(() => {});

    const tree = await render();
    expect(textOf(tree)).toContain("Couldn't Load Estimates");

    jest.mocked(fetchAthletesWithSession).mockResolvedValueOnce([athlete("Fresh Lifter")]);
    const retry = tree.root.findByProps({ accessibilityLabel: "Retry loading estimates" });
    await act(async () => {
      retry.props.onPress();
    });
    await flushEffects();

    expect(fetchAthletesWithSession).toHaveBeenCalledTimes(2);
    expect(fetchRecentAthleteHistoryForNames).toHaveBeenCalledWith(
      ["Fresh Lifter"],
      expect.any(String),
      new Map([["fresh lifter", new Set(["Fresh Lifter"])]]),
    );
    expect(textOf(tree)).toContain("Fresh Lifter");
    expect(textOf(tree)).not.toContain("Couldn't Load Estimates");
    act(() => tree.unmount());
  });

  it("says the session is empty instead of showing only the disclaimer", async () => {
    jest.mocked(fetchAthletesWithSession).mockResolvedValue([]);

    const tree = await render();

    expect(textOf(tree)).toContain("No Athletes in This Session");
    expect(tree.root.findAllByProps({ accessibilityLabel: "Retry loading estimates" }).length)
      .toBeGreaterThan(0);
    act(() => tree.unmount());
  });

  it("keeps cached estimates when the refresh answers with no athletes", async () => {
    jest.mocked(getSessionAthletesFromMeetCache).mockResolvedValue([athlete("Cached Lifter")]);
    jest.mocked(fetchAthletesWithSession).mockResolvedValue([]);

    const tree = await render();

    expect(textOf(tree)).toContain("Cached Lifter");
    expect(textOf(tree)).not.toContain("No Athletes in This Session");
    expect(textOf(tree)).not.toContain("Refreshing");
    expect(fetchRecentAthleteHistoryForNames).toHaveBeenCalledTimes(1);
    expect(jest.mocked(fetchRecentAthleteHistoryForNames)).toHaveBeenCalledWith(
      ["Cached Lifter"], expect.any(String), new Map([["cached lifter", new Set(["Cached Lifter"])]]),
    );
    act(() => tree.unmount());
  });

  it("refetches when the fresh entrant has another membership under the cached name", async () => {
    jest.mocked(getSessionAthletesFromMeetCache).mockResolvedValue([{ ...athlete("Sam Lee"), memberId: "111111" }]);
    jest.mocked(fetchAthletesWithSession).mockResolvedValue([{ ...athlete("Sam Lee"), memberId: "222222" }]);
    const tree = await render();
    expect(fetchRecentAthleteHistoryForNames).toHaveBeenCalledTimes(2);
    expect(fetchRecentAthleteHistoryForNames).toHaveBeenLastCalledWith(
      ["Sam Lee"], expect.any(String), new Map([["sam lee", new Set(["222222"])]]),
    );
    act(() => tree.unmount());
  });

  it("explains an offline session that was never downloaded", async () => {
    jest.mocked(isNetworkAvailable).mockResolvedValue(false);

    const tree = await render();

    expect(textOf(tree)).toContain("You're Offline");
    expect(fetchAthletesWithSession).not.toHaveBeenCalled();
    act(() => tree.unmount());
  });

  it("never lets the previous session's refresh land after a session change", async () => {
    jest.mocked(getSessionAthletesFromMeetCache).mockImplementation(async (_meet, session) =>
      session === 1 ? [athlete("Session One Cached")] : [],
    );
    let resolveSessionOne!: (rows: ReturnType<typeof athlete>[]) => void;
    jest.mocked(fetchAthletesWithSession).mockImplementation(async (_meet, session) =>
      session === 1
        ? new Promise((resolve) => {
            resolveSessionOne = resolve;
          })
        : [athlete("Session Two Lifter", 2)],
    );

    const tree = await render();
    expect(textOf(tree)).toContain("Session One Cached");

    mockParams = { meet: "test-meet", sessionNumber: "2", platform: "Red" };
    await act(async () => {
      tree.update(<AttemptEstimatorScreen />);
    });
    await flushEffects();
    expect(textOf(tree)).toContain("Session Two Lifter");

    await act(async () => {
      resolveSessionOne([athlete("Session One Fresh")]);
    });
    await flushEffects();

    expect(textOf(tree)).toContain("Session Two Lifter");
    expect(textOf(tree)).not.toContain("Session One");
    expect(textOf(tree)).not.toContain("Refreshing");
    act(() => tree.unmount());
  });

  it("identifies each namesake and expands only the tapped row, even with a shared placeholder", async () => {
    const row = { ...athlete("Taylor Example"), wso: "Carolina", memberId: "noid:taylor-example" };
    jest.mocked(fetchAthletesWithSession).mockResolvedValue([{ ...row, club: "East" }, { ...row, club: "West" }]);
    const tree = await render();
    const headings = () =>
      tree.root.findAll(
        (node) =>
          node.props.accessibilityRole === "button" &&
          node.props.accessibilityState?.expanded !== undefined &&
          typeof node.props.onPress === "function",
        { deep: false },
      );
    const shown = textOf(tree);
    expect(shown).toContain("Taylor Example · Carolina · Senior · East");
    expect(shown).toContain("Taylor Example · Carolina · Senior · West");
    expect(shown).not.toContain(row.memberId);
    const expanded = () => headings().map((button) => button.props.accessibilityState.expanded);
    expect(expanded()).toEqual([false, false]);
    await act(async () => { headings()[1]?.props.onPress(); });
    expect(expanded()).toEqual([false, true]);
    act(() => tree.unmount());
  });
});
