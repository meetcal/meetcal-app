import React from "react";
import { Animated, Pressable, ScrollView, Text } from "react-native";
import { act, type ReactTestRenderer } from "react-test-renderer";
import AttemptEstimatorScreen from "@/app/shared-screens/attempt-estimator";
import type { AthleteMeetResult, LiftResult } from "@/data/types/athletes";
import type { RosterMembers } from "@/lib/athletes";
import { athleteHistoriesSaved } from "@/lib/database/athlete-history-store";
import { meetAthletesSaved } from "@/lib/database/meet-data-saves";
import { isNetworkAvailable } from "@/lib/networkUtils";
import { flushEffects } from "@/test-support/async";
import { renderTree } from "@/test-support/render";
import { ATTEMPT_HISTORY_YEARS, getHistoryCutoffDate } from "@/utils/dateTime";

void [Animated, Pressable, ScrollView];

let mockParams = { meet: "test-meet", sessionNumber: "1", platform: "Red" };
const mockAttempted = <A,>(work: () => Promise<A>) => jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(work);
const mockStoredRoster = jest.fn<Promise<LiftResult[]>, [string, number, string]>(async () => []);
const mockRosterSaved = jest.fn<Promise<void>, [string, number, string, LiftResult[], number]>(async () => {});
const mockStoredResults = jest.fn<Promise<Record<string, AthleteMeetResult[]>>, [string[]]>(async () => ({}));
const mockSessionRoster = jest.fn<Promise<LiftResult[]>, [string, number, string]>();
const mockRecentResults = jest.fn<Promise<AthleteMeetResult[]>, [string[], string, RosterMembers]>(async () => []);
jest.mock("@/components/ui/SubscriptionGate", () => jest.requireActual("@/test-support/open-subscription-gate"));
jest.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  useLocalSearchParams: () => mockParams,
}));
jest.mock("@/lib/database/session-roster-cache", () => ({
  storedSessionRoster: (...args: [string, number, string]) => mockAttempted(() => mockStoredRoster(...args)),
  sessionRosterSaved: (...args: [string, number, string, LiftResult[], number]) => mockAttempted(() => mockRosterSaved(...args)),
}));
jest.mock("@/lib/database/athlete-history-store", () => ({
  cachedResults: (names: string[]) => mockAttempted(() => mockStoredResults(names)),
  athleteHistoriesSaved: jest.fn(),
}));
jest.mock("@/lib/database/meet-data-saves", () => ({ meetAthletesSaved: jest.fn() }));
jest.mock("@/lib/database/queries", () => ({
  latestSessionRoster: (...args: [string, number, string]) => mockAttempted(() => mockSessionRoster(...args)),
}));
jest.mock("@/lib/api/results-api", () => ({
  recentResults: (...args: [string[], string, RosterMembers]) => mockAttempted(() => mockRecentResults(...args)),
}));
jest.mock("@/lib/networkUtils", () => ({ isNetworkAvailable: jest.fn(async () => true) }));

const athlete = (name: string, number = 1, platform: "Red" | "Blue" = "Red") => ({
  memberId: name,
  name,
  age: 25,
  club: "Club",
  gender: "Men",
  weightClass: "89kg",
  entryTotal: 250,
  adaptive: false,
  session: { number, platform },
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
    mockStoredRoster.mockResolvedValue([]);
    mockStoredResults.mockResolvedValue({});
  });

  it("shows cached estimates while the network refresh is still running", async () => {
    mockStoredRoster.mockResolvedValue([athlete("Cached Lifter")]);
    mockSessionRoster.mockReturnValue(new Promise(() => {}));

    const tree = await render();

    expect(textOf(tree)).toContain("Cached Lifter");
    expect(textOf(tree)).toContain("Refreshing");
    act(() => tree.unmount());
  });

  it("keeps cached estimates and says so when the refresh fails", async () => {
    mockStoredRoster.mockResolvedValue([athlete("Cached Lifter")]);
    mockSessionRoster.mockRejectedValue(new Error("timeout"));
    jest.spyOn(console, "error").mockImplementation(() => {});

    const tree = await render();

    expect(textOf(tree)).toContain("Cached Lifter");
    expect(textOf(tree)).toContain("Couldn't refresh");
    expect(textOf(tree)).not.toContain("Refreshing");
    act(() => tree.unmount());
  });

  it("shows an error with Retry when nothing is cached and the fetch fails", async () => {
    mockSessionRoster.mockRejectedValueOnce(new Error("timeout"));
    jest.spyOn(console, "error").mockImplementation(() => {});

    const tree = await render();
    expect(textOf(tree)).toContain("Couldn't Load Estimates");

    mockSessionRoster.mockResolvedValueOnce([athlete("Fresh Lifter")]);
    const retry = tree.root.findByProps({ accessibilityLabel: "Retry loading estimates" });
    await act(async () => {
      retry.props.onPress();
    });
    await flushEffects();

    expect(mockSessionRoster).toHaveBeenCalledTimes(2);
    expect(mockRecentResults).toHaveBeenCalledWith(
      ["Fresh Lifter"],
      expect.any(String),
      new Map([["fresh lifter", new Set(["Fresh Lifter"])]]),
    );
    expect(textOf(tree)).toContain("Fresh Lifter");
    expect(textOf(tree)).not.toContain("Couldn't Load Estimates");
    act(() => tree.unmount());
  });

  it("says the session is empty instead of showing only the disclaimer", async () => {
    mockSessionRoster.mockResolvedValue([]);

    const tree = await render();

    expect(textOf(tree)).toContain("No Athletes in This Session");
    expect(tree.root.findAllByProps({ accessibilityLabel: "Retry loading estimates" }).length)
      .toBeGreaterThan(0);
    act(() => tree.unmount());
  });

  it("keeps cached estimates when the refresh answers with no athletes", async () => {
    mockStoredRoster.mockResolvedValue([athlete("Cached Lifter")]);
    mockSessionRoster.mockResolvedValue([]);

    const tree = await render();

    expect(textOf(tree)).toContain("Cached Lifter");
    expect(textOf(tree)).not.toContain("No Athletes in This Session");
    expect(textOf(tree)).not.toContain("Refreshing");
    expect(mockRecentResults).toHaveBeenCalledTimes(1);
    expect(mockRecentResults).toHaveBeenCalledWith(
      ["Cached Lifter"], expect.any(String), new Map([["cached lifter", new Set(["Cached Lifter"])]]),
    );
    act(() => tree.unmount());
  });

  it("refetches when the fresh entrant has another membership under the cached name", async () => {
    mockStoredRoster.mockResolvedValue([{ ...athlete("Sam Lee"), memberId: "111111" }]);
    mockSessionRoster.mockResolvedValue([{ ...athlete("Sam Lee"), memberId: "222222" }]);
    const tree = await render();
    expect(mockRecentResults).toHaveBeenCalledTimes(2);
    expect(mockRecentResults).toHaveBeenLastCalledWith(
      ["Sam Lee"], expect.any(String), new Map([["sam lee", new Set(["222222"])]]),
    );
    act(() => tree.unmount());
  });

  it("explains an offline session that was never downloaded", async () => {
    jest.mocked(isNetworkAvailable).mockResolvedValue(false);

    const tree = await render();

    expect(textOf(tree)).toContain("You're Offline");
    expect(mockSessionRoster).not.toHaveBeenCalled();
    act(() => tree.unmount());
  });

  it("never lets the previous session's refresh land after a session change", async () => {
    mockStoredRoster.mockImplementation(async (_meet, session) =>
      session === 1 ? [athlete("Session One Cached")] : [],
    );
    let resolveSessionOne!: (rows: ReturnType<typeof athlete>[]) => void;
    mockSessionRoster.mockImplementation(async (_meet, session) =>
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
    mockSessionRoster.mockResolvedValue([{ ...row, club: "East" }, { ...row, club: "West" }]);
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
    expect(shown).toContain("Taylor Example · East");
    expect(shown).toContain("Taylor Example · West");
    expect(shown).not.toContain(row.memberId);
    const expanded = () => headings().map((button) => button.props.accessibilityState.expanded);
    expect(expanded()).toEqual([false, false]);
    await act(async () => { headings()[1]?.props.onPress(); });
    expect(expanded()).toEqual([false, true]);
    act(() => tree.unmount());
  });
});

describe("attempt estimator history fetch", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockParams = { meet: "test-meet", sessionNumber: "1", platform: "Red" };
    mockStoredRoster.mockResolvedValue([]);
  });

  it("fetches history for the session's athletes only and never writes the full-history keys", async () => {
    const inSession = [athlete("Session Lifter A"), athlete("Session Lifter B")];
    mockSessionRoster.mockResolvedValue([
      ...inSession,
      athlete("Other Session Lifter", 2, "Blue"),
      athlete("Other Platform Lifter", 1, "Blue"),
    ]);
    const historyRow = { name: "Session Lifter A", date: "2025-06-01" };
    mockRecentResults.mockResolvedValue([historyRow as never]);

    const tree = await render();

    expect(mockSessionRoster.mock.calls).toEqual([["test-meet", 1, "Red"]]);
    expect(mockRosterSaved.mock.calls).toEqual([["test-meet", 1, "Red", inSession, expect.any(Number)]]);
    expect(mockRecentResults.mock.calls).toEqual([
      [["Session Lifter A", "Session Lifter B"], getHistoryCutoffDate(ATTEMPT_HISTORY_YEARS), expect.any(Map)],
    ]);
    expect(meetAthletesSaved).not.toHaveBeenCalled();
    expect(athleteHistoriesSaved).not.toHaveBeenCalled();
    act(() => tree.unmount());
  });

  it("still shows fresh estimates when the session cache write fails", async () => {
    const warned = jest.spyOn(console, "warn").mockImplementation(() => {});
    mockSessionRoster.mockResolvedValue([athlete("Session Lifter A")]);
    mockRosterSaved.mockRejectedValueOnce(new Error("SQLITE_FULL"));

    const tree = await render();

    expect(mockRecentResults).toHaveBeenCalledWith(["Session Lifter A"], getHistoryCutoffDate(ATTEMPT_HISTORY_YEARS), expect.any(Map));
    expect(textOf(tree)).toContain("Session Lifter A");
    act(() => tree.unmount());
    warned.mockRestore();
  });

  it("asks for no history once the screen has closed", async () => {
    let answer!: (rows: ReturnType<typeof athlete>[]) => void;
    mockSessionRoster.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const tree = await render();
    act(() => tree.unmount());
    answer([athlete("Session Lifter A")]);
    await flushEffects();
    expect(mockRecentResults).not.toHaveBeenCalled();
  });

  it("asks for nothing when the link names no session", async () => {
    mockParams = { meet: "test-meet", sessionNumber: "", platform: "Red" };
    const tree = await render();
    expect(textOf(tree)).toContain("Missing session information.");
    expect(mockStoredRoster).not.toHaveBeenCalled();
    expect(mockSessionRoster).not.toHaveBeenCalled();
    act(() => tree.unmount());
  });
});
