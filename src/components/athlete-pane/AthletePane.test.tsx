import { AthletePane } from "@/components/athlete-pane/AthletePane";
import { ANSWERED_PAGES_LIMIT } from "@/hooks/useAthleteResults";
import { LAST_YEAR_BESTS_FAILED_TEXT } from "@/hooks/useLastYearBests";
import type { AthleteLookup, AthleteMeetResult } from "@/data/types/athletes";
import type { AthleteRequest } from "@/lib/api/results-api";
import type { LifterPick } from "@/lib/athlete-selection";
import type { PremiumAccess } from "@/lib/premium-access";
import type { AthleteBestsLookup } from "@/lib/year-bests";
import React, { useState } from "react";
import { StyleSheet } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

let mockAccess: PremiumAccess = "granted";
const mockRequirePremium = jest.fn((_options: { feature: string; returnPath: string }) => false);
const mockRecheck = jest.fn();
const mockSave = jest.fn(async (..._args: unknown[]) => {});
const mockFetch = jest.fn<Promise<AthleteLookup>, [AthleteRequest]>();
const mockBestsLookup = jest.fn<Promise<AthleteBestsLookup>, [readonly string[]]>();
const mockNetworkListeners = new Set<(isConnected: boolean) => void>();

jest.mock("@/contexts/ThemeContext", () => ({ useTheme: () => ({ currentTheme: "dark" }) }));
jest.mock("@/contexts/SubscriptionContext", () => ({
  useSubscription: () => ({ recheckSubscription: mockRecheck }),
}));
jest.mock("@/hooks/useRequirePremium", () => ({
  useRequirePremium: () => ({ access: mockAccess, requirePremium: mockRequirePremium }),
}));
jest.mock("@/lib/networkUtils", () => ({
  isNetworkAvailable: async () => true,
  subscribeToNetworkChanges: (listener: (isConnected: boolean) => void) => {
    mockNetworkListeners.add(listener);
    return () => mockNetworkListeners.delete(listener);
  },
}));
jest.mock("@/lib/year-bests", () => ({
  ...jest.requireActual("@/lib/year-bests"),
  lookUpAthleteBests: (names: readonly string[]) => mockBestsLookup(names),
}));
jest.mock("@/lib/database/athlete-bests-store", () => ({
  ...jest.requireActual("@/lib/database/athlete-bests-store"),
  getStoredAthleteBestsForNames: jest.fn(async () => ({})),
}));
jest.mock("@/lib/database/queries", () => ({
  fetchAthleteResults: (request: AthleteRequest) => mockFetch(request),
}));
jest.mock("@/lib/database/athlete-history-store", () => ({
  getAllCachedLiftingResultsForAthlete: jest.fn(async () => []),
}));
jest.mock("@/lib/database/browsed-athlete-results", () => ({
  readBrowsedAthleteResults: jest.fn(async () => null),
  saveBrowsedAthleteResults: (...args: unknown[]) => mockSave(...args),
}));
jest.mock("@/components/ui/IconSymbol", () => ({ IconSymbol: () => null }));
jest.mock("@/components/ui/Button", () => ({ Button: () => null }));
jest.mock("@/components/athlete-results/RateBar", () => ({ RateBar: () => null }));
jest.mock("react-native-reanimated", () => ({
  __esModule: true,
  default: { View: jest.requireActual("react-native").View },
  FadeIn: { duration: () => ({}) },
}));
jest.mock("@shopify/flash-list", () => {
  const { View } = jest.requireActual("react-native");
  return {
    FlashList: (props: {
      data: unknown[];
      ListHeaderComponent: React.ReactNode;
      renderItem: (info: { item: unknown; index: number }) => React.ReactNode;
    }) => (
      <View>
        {props.ListHeaderComponent}
        {props.data.map((item, index) => (
          <View key={index}>{props.renderItem({ item, index })}</View>
        ))}
      </View>
    ),
  };
});

const ABIGAIL = {
  memberId: "7",
  name: "Abigail Cooper",
  age: 24,
  club: "Fourteen Forty Collective",
  entryTotal: 220,
  weightClass: "69",
};
const row = (name: string, meet: string): AthleteMeetResult => ({
  event_id: meet,
  meet,
  date: "2026-06-21",
  name,
  age: "Open 69kg",
  body_weight: 68,
  snatch1: 96,
  snatch2: 99,
  snatch3: 101,
  snatch_best: 101,
  cj1: 120,
  cj2: 125,
  cj3: -128,
  cj_best: 125,
  total: 226,
});
const resultsFor = (name: string, meet: string): AthleteLookup => ({
  kind: "results",
  lifter: null,
  rows: [row(name, meet)],
  prs: { snatch: 0, cj: 0, total: 0 },
});

const bestsFor = (names: readonly string[], total: number | null): AthleteBestsLookup => ({
  answered: Object.fromEntries(names.map((name) => [name, { snatch_best: null, cj_best: null, total }])),
  unanswered: [],
});

let tree: ReactTestRenderer;
type PaneProps = Omit<React.ComponentProps<typeof AthletePane>, "lifterPick" | "onPickLifter">;
function PaneWithPick(props: PaneProps) {
  const [lifterPick, setLifterPick] = useState<LifterPick | null>(null);
  return <AthletePane {...props} lifterPick={lifterPick} onPickLifter={setLifterPick} />;
}
const element = (overrides: Partial<PaneProps> = {}) => (
  <PaneWithPick
    athlete={ABIGAIL}
    isAutomatic={false}
    session={null}
    returnPath="/back"
    bottomInset={0}
    {...overrides}
  />
);
const settle = async (update: () => void) => {
  await act(async () => {
    update();
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
};
const setConnected = (isConnected: boolean) =>
  settle(() => {
    for (const listener of [...mockNetworkListeners]) listener(isConnected);
  });
const text = () => JSON.stringify(tree.toJSON());
const press = (label: string) =>
  settle(() => {
    const pressable = tree.root
      .findAll((node) => typeof node.props.onPress === "function")
      .filter((node) => node.findAll((child) => child.props.children === label).length > 0)
      .at(-1);
    if (!pressable) throw new Error(`nothing to press for ${label}`);
    pressable.props.onPress();
  });

beforeAll(() => {
  globalThis.requestIdleCallback ??= ((run: () => void) => setTimeout(run, 0)) as never;
  globalThis.cancelIdleCallback ??= ((handle: number) => clearTimeout(handle)) as never;
});
beforeEach(() => {
  jest.clearAllMocks();
  mockAccess = "granted";
  mockFetch.mockImplementation(async (request) => resultsFor(request.name, `${request.name} Open`));
  mockBestsLookup.mockImplementation(async (names) => bestsFor(names, 226));
});
afterEach(() => act(() => tree.unmount()));

describe("AthletePane", () => {
  it("shows a subscriber the entry, the bests, the success rates and the meets", async () => {
    await settle(() => {
      tree = create(element());
    });
    expect(mockFetch).toHaveBeenCalledWith({ name: "Abigail Cooper", membership: "7" });
    for (const shown of ["69kg", "220kg", "226kg", "Success Rates", "Abigail Cooper Open", "PR"]) {
      expect(text()).toContain(shown);
    }
  });

  it("gives a meet's name the row's free width, so its last word is never cut (#901)", async () => {
    await settle(() => {
      tree = create(element());
    });
    const name = tree.root.find((node) => typeof node.type === "string" && node.props.children === `${ABIGAIL.name} Open`);
    expect(StyleSheet.flatten(name.props.style)).toMatchObject({ flex: 1 });
  });

  it("loads the history and the bests that failed offline once the connection returns", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const jitter = jest.spyOn(Math, "random").mockReturnValue(0);
    const offline = new TypeError("Network request failed");
    mockFetch.mockRejectedValueOnce(offline);
    mockBestsLookup.mockRejectedValueOnce(offline);
    const athlete = { ...ABIGAIL, memberId: "9", name: "Offline Lifter" };
    await settle(() => {
      tree = create(element({ athlete }));
    });
    expect(text()).toContain(LAST_YEAR_BESTS_FAILED_TEXT);
    expect(text()).not.toContain("—");

    await setConnected(false);
    await setConnected(true);
    await settle(() => {});
    expect(text()).toContain("Offline Lifter Open");
    expect(mockBestsLookup).toHaveBeenCalledTimes(2);
    expect(text()).toContain("226kg");
    expect(text()).not.toContain(LAST_YEAR_BESTS_FAILED_TEXT);
    jitter.mockRestore();
    warn.mockRestore();
  });

  it("shows dashes, and asks once, for a lifter with no bests", async () => {
    mockBestsLookup.mockImplementation(async (names) => bestsFor(names, null));
    await settle(() => {
      tree = create(element({ athlete: { ...ABIGAIL, memberId: "10", name: "New Lifter" } }));
    });
    await setConnected(false);
    await setConnected(true);
    expect(text().match(/"—"/g)?.length).toBeGreaterThanOrEqual(3);
    expect(text()).not.toContain(LAST_YEAR_BESTS_FAILED_TEXT);
    expect(mockBestsLookup).toHaveBeenCalledTimes(1);
  });

  it("replaces the previous athlete's meets when another is selected", async () => {
    await settle(() => {
      tree = create(element());
    });
    await settle(() => tree.update(element({ athlete: { ...ABIGAIL, memberId: "8", name: "Ada Smith" } })));
    expect(text()).toContain("Ada Smith Open");
    expect(text()).not.toContain("Abigail Cooper");
  });

  it("keeps a tapped athlete's history for offline, but not one the list chose", async () => {
    await settle(() => {
      tree = create(element({ isAutomatic: true }));
    });
    expect(text()).toContain("Abigail Cooper Open");
    expect(mockSave).not.toHaveBeenCalled();

    await settle(() => tree.update(element({ athlete: { ...ABIGAIL, memberId: "8", name: "Ada Smith" } })));
    expect(mockSave).toHaveBeenCalledTimes(1);
  });

  it("keeps the history of an athlete the list chose once they are tapped", async () => {
    await settle(() => {
      tree = create(element({ isAutomatic: true }));
    });
    await settle(() => tree.update(element({ isAutomatic: false })));
    expect(mockSave).toHaveBeenCalledTimes(1);
  });

  it("asks again without old rows after more athletes than it keeps in memory", async () => {
    let answerAgain: (lookup: AthleteLookup) => void = () => {};
    await settle(() => {
      tree = create(element());
    });
    for (let index = 0; index < ANSWERED_PAGES_LIMIT; index += 1) {
      await settle(() =>
        tree.update(element({ athlete: { ...ABIGAIL, memberId: `m${index}`, name: `Lifter ${index}` } })),
      );
    }
    mockFetch.mockImplementation(() => new Promise((resolve) => (answerAgain = resolve)));
    await settle(() => tree.update(element()));
    expect(text()).not.toContain("Abigail Cooper Open");
    await settle(() => answerAgain(resultsFor("Abigail Cooper", "Abigail Cooper Open")));
    expect(text()).toContain("Abigail Cooper Open");
  });

  it("reads no premium data for a free user and offers to unlock it", async () => {
    mockAccess = "denied";
    await settle(() => {
      tree = create(element());
    });
    expect(mockFetch).not.toHaveBeenCalled();
    expect(mockBestsLookup).not.toHaveBeenCalled();
    expect(text()).toContain("220kg");

    await press("Unlock with Premium");
    expect(mockRequirePremium).toHaveBeenCalledWith(
      expect.objectContaining({ feature: "athlete-results", returnPath: "/back" }),
    );
  });

  it("does not offer the paywall while the subscription is unknown", async () => {
    mockAccess = "unknown";
    await settle(() => {
      tree = create(element());
    });
    expect(text()).toContain("Can't confirm your subscription");
    expect(text()).not.toContain("Unlock with Premium");
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("picks between lifters who share a name in place, and can go back to the choice", async () => {
    mockFetch.mockImplementation(async (request) =>
      request.lifter
        ? resultsFor(request.name, `Lifter ${request.lifter} Open`)
        : {
            kind: "choose",
            name: request.name,
            otherResults: 0,
            lifters: [
              { id: "a", name: "Abigail Cooper", label: "Texas", results: 3, latestDate: "2026-01-02" },
              { id: "b", name: "Abigail Cooper", label: "Ohio", results: 1, latestDate: "2025-01-02" },
            ],
          },
    );
    await settle(() => {
      tree = create(element());
    });
    await press("Ohio");
    expect(text()).toContain("Lifter b Open");

    await press("Choose Another Lifter");
    expect(text()).toContain("Texas");
    expect(text()).not.toContain("Lifter b Open");
  });

  it("opens the athlete's session", async () => {
    const onPress = jest.fn();
    await settle(() => {
      tree = create(
        element({ session: { label: "Session 14 • Red", dateLabel: "Sat, Jun 20 • 9:00 AM EDT", onPress } }),
      );
    });
    expect(text()).toContain("Sat, Jun 20 • 9:00 AM EDT");
    await press("Session 14 • Red");
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});
