import { mockIsNetworkAvailable } from "@/test-support/mocked-network";
import * as Effect from "effect/Effect";
import * as Sharing from "expo-sharing";
import React from "react";
import { Alert, Animated, Pressable, ScrollView, TextInput } from "react-native";
import { captureRef } from "react-native-view-shot";
import { act, create, type ReactTestRenderer, type TestRendererOptions } from "react-test-renderer";

import StartListScreen from "@/components/start-list/StartListScreen";
import type { PillFilterConfig } from "@/components/ui/filters";
import type { LifterPick } from "@/lib/athlete-selection";
import type { LiftResult } from "@/data/types/athletes";
import { storedMeetData } from "@/lib/database/meet-data-reads";
import { startListAthleteKey } from "@/lib/start-list-utils";
import { showToast } from "@/lib/toast";
import { loadBests } from "@/test-support/athlete-bests";
import { itemAt } from "@/test-support/checked-access";
import { flushEffects, until } from "@/test-support/async";

void [Animated, Pressable, ScrollView, TextInput];

type PillBarProps = {
  configs: PillFilterConfig[];
  onSelect: (id: string, value: string) => void;
  onReset?: () => void;
};
type ActionModalProps = {
  onSaveAll: () => void;
  onSaveToCalendar: () => void;
  onCreateShareableSchedule: () => void;
  onDownloadShareableSchedule: () => void;
};
type ClubModalProps = {
  onSelectClub: (club: string) => void;
  onToggleStarredClub: (club: string) => void;
};

const mockPillBar = jest.fn((_props: PillBarProps) => null);
const mockActionModal = jest.fn((_props: ActionModalProps) => null);
const mockClubModal = jest.fn((_props: ClubModalProps) => null);
type FlashListProps = {
  data: LiftResult[];
  keyboardShouldPersistTaps?: string;
  keyboardDismissMode?: string;
  ListFooterComponent?: React.ReactElement<{ surface: string; meetName: string | null }>;
  renderItem: (info: { item: LiftResult; index: number }) => React.ReactElement<{
    onSeeAllResults: (request: { name: string; membership?: string }) => void;
    onExpand: (athleteKey: string) => void;
  }>;
  maintainVisibleContentPosition?: { disabled?: boolean };
  ref?: {
    current: {
      scrollToIndex?: (params: { index: number }) => Promise<void>;
      scrollToOffset?: (params: { offset: number }) => void;
    } | null;
  };
};
const mockFlashList = jest.fn((_props: FlashListProps) => null);
const mockRequireAuth = jest.fn((_options: { feature: string }) => true as boolean | null);
const mockSaveSessions = jest.fn(
  async (..._args: unknown[]): Promise<{ total: number; saved: number }> => ({
    total: 1,
    saved: 1,
  }),
);
const mockPush = jest.fn();
const mockMeet: { selectedMeet: string | null } = { selectedMeet: "Meet A" };
const mockSubscription: { isSubscribed: boolean | null } = { isSubscribed: true };

jest.mock("@/components/ui/filters", () => ({
  FilterPillBar: (props: PillBarProps) => mockPillBar(props),
  ClubFilterModal: (props: ClubModalProps) => mockClubModal(props),
}));
jest.mock("@/components/start-list/ActionModal", () => ({
  __esModule: true,
  default: (props: ActionModalProps) => mockActionModal(props),
}));
jest.mock("@shopify/flash-list", () => ({
  FlashList: (props: FlashListProps) => mockFlashList(props),
}));
jest.mock("@/components/start-list/AthleteItem", () => ({ AthleteItem: () => null }));
type AthletePaneProps = {
  athlete: LiftResult;
  session: { onPress: () => void } | null;
  isAutomatic: boolean;
  lifterPick: LifterPick | null;
  onPickLifter: (pick: LifterPick | null) => void;
};
const mockAthletePane = jest.fn((_props: AthletePaneProps) => null);
const mockSelect: { current: ((key: string) => void) | null } = { current: null };
jest.mock("@/components/athlete-pane/AthletePane", () => ({
  AthletePane: (props: AthletePaneProps) => {
    mockSelect.current = jest.requireActual("@/contexts/ExpandedIdContext").useSetExpandedId();
    return mockAthletePane(props);
  },
}));
const mockWindow = { width: 393 };
jest.mock("react-native/Libraries/Utilities/useWindowDimensions", () => ({
  __esModule: true,
  default: () => ({ width: mockWindow.width, height: 662, scale: 3, fontScale: 1 }),
}));
jest.mock("@/components/start-list/StartListSkeleton", () => ({
  StartListSkeleton: () => null,
}));
jest.mock("@/components/calendar/CalendarDestinationPickerModal", () => ({
  CalendarDestinationPickerModal: () => null,
}));
jest.mock("@/components/share/ImagePreviewModal", () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock("@/components/share/ShareScheduleView", () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock("@/components/ui/EmptyState", () => ({ EmptyState: () => null }));
jest.mock("@/lib/toast", () => ({ showToast: jest.fn() }));
jest.mock("@/contexts/SelectedMeetContext", () => ({
  useSelectedMeet: () => ({
    selectedMeet: mockMeet.selectedMeet,
    meetDetails: null,
  }),
}));
jest.mock("@/contexts/SubscriptionContext", () => ({
  useSubscription: () => ({ isSubscribed: mockSubscription.isSubscribed }),
}));
jest.mock("@/contexts/SavedSessionsContext", () => ({
  useSavedSessions: () => ({ athletesSaved: (...asked: unknown[]) => jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(() => mockSaveSessions(...asked)) }),
}));
jest.mock("@/hooks/useAuthGuard", () => ({
  useAuthGuard: () => ({ requireAuth: mockRequireAuth }),
}));
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush }),
  useNavigation: () => ({ setOptions: jest.fn() }),
}));
jest.mock("@/lib/database/meet-data-reads", () => ({ storedMeetData: jest.fn() }));
jest.mock("@/lib/database/queries", () => ({
  latestSessionRoster: () => jest.requireActual("effect/Effect").succeed([]),
}));
jest.mock("@/lib/database/schedule-resource", () => ({
  scheduleResource: {
    loadCached: () => jest.requireActual<typeof import("effect/Effect")>("effect/Effect").succeed(null),
    revalidate: () => jest.requireActual<typeof import("effect/Effect")>("effect/Effect").succeed({ data: [] }),
  },
}));
jest.mock("@/lib/networkUtils", () => jest.requireActual("@/test-support/mocked-network"));
jest.mock("@/lib/athlete-bests", () => jest.requireActual("@/test-support/athlete-bests"));
jest.mock("@/lib/haptics", () => ({
  lightImpact: jest.fn(),
  successNotification: jest.fn(),
}));
jest.mock("@/utils/calendar", () => jest.requireActual<typeof import("@/test-support/mocked-calendar")>("@/test-support/mocked-calendar").mockedCalendar());
jest.mock("react-native-view-shot", () => ({ captureRef: jest.fn(async () => "file:///shot.png") }));
jest.mock("expo-file-system", () => ({ File: jest.fn(() => ({ uri: "file:///x.csv", write: jest.fn(async () => {}) })), Paths: { cache: "cache" } }));
jest.mock("expo-sharing", () => ({
  isAvailableAsync: jest.fn(async () => false),
  shareAsync: jest.fn(async () => {}),
}));
jest.mock("expo-store-review", () => ({
  isAvailableAsync: jest.fn(async () => false),
  requestReview: jest.fn(),
}));

function lifter(overrides: Partial<LiftResult>): LiftResult {
  return {
    memberId: overrides.name ?? "id",
    name: "Lifter",
    age: 25,
    club: "Club",
    gender: "Male",
    weightClass: "89",
    entryTotal: 200,
    adaptive: false,
    ...overrides,
  };
}

const ROSTERS: Record<string, LiftResult[]> = {
  "Meet A": [
    lifter({ name: "John Smith", weightClass: "110", club: "Barbell Club" }),
    lifter({ name: "Jane Doe", weightClass: "110", club: "Lift House" }),
    lifter({ name: "Alex Moore", weightClass: "94", club: "Barbell Club" }),
  ],
  "Meet B": [
    lifter({ name: "Sam Lee", weightClass: "71" }),
    lifter({ name: "Chris Park", weightClass: "79" }),
  ],
};

const lastCall = <T,>(mock: jest.Mock<null, [T]>): T => {
  const calls = mock.mock.calls;
  if (calls.length === 0) throw new Error("component was never rendered");
  return itemAt(calls, -1)[0];
};
const pillBar = () => lastCall(mockPillBar);
const actions = () => lastCall(mockActionModal);
const clubModal = () => lastCall(mockClubModal);
const pill = (id: string) => {
  const config = pillBar().configs.find((c) => c.id === id);
  if (!config) throw new Error(`no ${id} pill`);
  return config;
};
const shownNames = () => lastCall(mockFlashList).data.map((a) => a.name);

let tree!: ReactTestRenderer;

function search(text: string) {
  act(() => {
    tree.root.findByProps({ testID: "start-list-search" }).props.onChangeText(text);
  });
}

async function mount(options?: TestRendererOptions) {
  act(() => {
    tree = create(<StartListScreen />, options);
  });
  await flushEffects();
}

beforeEach(() => {
  mockIsNetworkAvailable.mockResolvedValue(false);
  jest.clearAllMocks();
  loadBests.mockResolvedValue({});
  mockMeet.selectedMeet = "Meet A";
  mockSubscription.isSubscribed = true;
  mockWindow.width = 393;
  mockRequireAuth.mockImplementation(() => true);
  jest.mocked(storedMeetData).mockImplementation((meet) =>
    Effect.succeed({ athletes: ROSTERS[meet] ?? [], schedule: [], hasPackage: false, athletesSyncedAt: 0, lastSyncTime: 0 }),
  );
  jest.spyOn(Alert, "alert").mockImplementation(() => {});
  jest.spyOn(console, "info").mockImplementation(() => {});
});

afterEach(() => {
  act(() => tree.unmount());
  jest.restoreAllMocks();
});

describe("Start List weight-class pill", () => {
  it("offers the heaviest class present as itself and filters on it", async () => {
    await mount();
    expect(pill("weightClass").options.map((o) => o.label)).toEqual(["94", "110"]);

    act(() => pillBar().onSelect("weightClass", "110kg"));
    expect(shownNames()).toEqual(["Jane Doe", "John Smith"]);
  });
});

describe("Start List filters across meets", () => {
  it("drops the previous meet's filters when another meet is selected", async () => {
    await mount();
    act(() => pillBar().onSelect("weightClass", "110kg"));
    act(() => pillBar().onSelect("sort", "entryTotal"));
    expect(pill("weightClass").value).toBe("110kg");

    mockMeet.selectedMeet = "Meet B";
    act(() => tree.update(<StartListScreen />));
    await flushEffects();

    expect(pill("weightClass").value).toBe("");
    expect(pill("sort").value).toBe("");
    expect(shownNames()).toEqual(["Chris Park", "Sam Lee"]);
  });
});

describe("Start List search", () => {
  it("filters the list by the typed name", async () => {
    await mount();
    search("Smith ");
    expect(shownNames()).toEqual(["John Smith"]);
  });

  it("lets the first tap on a result reach the row while the keyboard is up", async () => {
    await mount();
    search("smith");
    expect(lastCall(mockFlashList).keyboardShouldPersistTaps).toBe("handled");
    expect(lastCall(mockFlashList).keyboardDismissMode).toBe("on-drag");
  });
});

describe("Start List Atlas link", () => {
  it("follows the listed athletes and leaves an empty search alone", async () => {
    await mount();
    expect(lastCall(mockFlashList).ListFooterComponent?.props).toEqual({
      surface: "app_start_list",
      meetName: "Meet A",
    });

    search("nobody here");
    expect(shownNames()).toEqual([]);
    expect(lastCall(mockFlashList).ListFooterComponent).toBeUndefined();
  });
});

describe("Start List best-lift sorts", () => {
  it("sends a free user to the paywall instead of sorting", async () => {
    mockSubscription.isSubscribed = false;
    await mount();
    act(() => pillBar().onSelect("sort", "bestSnatch"));

    expect(mockRequireAuth).toHaveBeenCalledWith(
      expect.objectContaining({ feature: "sort-athletes" }),
    );
    expect(mockPush).toHaveBeenCalledWith({
      pathname: "/shared-screens/paywall",
      params: { from: "/(tabs)/(start-list)", feature: "sort-athletes" },
    });
    expect(pill("sort").value).toBe("");
  });

  it("asks a signed-out user to sign in and goes no further", async () => {
    mockSubscription.isSubscribed = false;
    mockRequireAuth.mockImplementation(() => false);
    await mount();
    act(() => pillBar().onSelect("sort", "bestTotal"));
    expect(mockPush).not.toHaveBeenCalled();
    expect(pill("sort").value).toBe("");
  });

  it("keeps Entry Total free", async () => {
    mockSubscription.isSubscribed = false;
    await mount();
    act(() => pillBar().onSelect("sort", "entryTotal"));
    expect(mockRequireAuth).not.toHaveBeenCalled();
    expect(pill("sort").value).toBe("entryTotal");
  });

  it("sorts a subscriber's list by the bests", async () => {
    loadBests.mockResolvedValue({
      "Jane Doe": { snatch_best: 90, cj_best: 110, total: 200 },
      "Alex Moore": { snatch_best: 120, cj_best: 150, total: 270 },
    });
    await mount();
    act(() => pillBar().onSelect("sort", "bestSnatch"));
    await flushEffects();
    expect(mockPush).not.toHaveBeenCalled();
    expect(pill("sort").value).toBe("bestSnatch");
    expect(shownNames()).toEqual(["Alex Moore", "Jane Doe", "John Smith"]);
  });

  it("looks up only matching athletes and includes newly visible names when a filter clears", async () => {
    loadBests.mockImplementation(async (names) => {
      const totals = new Map([["John Smith", 250], ["Jane Doe", 300], ["Alex Moore", 200]]);
      return Object.fromEntries(names.map((name) => [
        name, { snatch_best: null, cj_best: null, total: totals.get(name) ?? 0 },
      ]));
    });
    await mount();
    act(() => lastCall(mockClubModal).onSelectClub("Barbell Club"));
    act(() => pillBar().onSelect("sort", "bestTotal"));
    await flushEffects();

    expect(loadBests).toHaveBeenCalledTimes(1);
    expect(loadBests).toHaveBeenCalledWith(["John Smith", "Alex Moore"]);
    expect(shownNames()).toEqual(["John Smith", "Alex Moore"]);

    act(() => lastCall(mockClubModal).onSelectClub(""));
    await flushEffects();
    expect(shownNames()).toEqual(["Jane Doe", "John Smith", "Alex Moore"]);
  });

  it("skips a search with no matches and sorts just the athletes matching the next search", async () => {
    await mount();
    search("No such name");
    act(() => pillBar().onSelect("sort", "bestCJ"));
    await flushEffects();
    expect(loadBests).not.toHaveBeenCalled();

    search("smith");
    await flushEffects();
    expect(loadBests).toHaveBeenCalledWith(["John Smith"]);
    expect(shownNames()).toEqual(["John Smith"]);
  });
});

describe("Start List Add to Saved", () => {
  it("asks a signed-out user to sign in instead of confirming the save", async () => {
    mockRequireAuth.mockImplementation(() => false);
    await mount();

    await act(async () => {
      await lastCall(mockActionModal).onSaveAll();
    });

    expect(mockRequireAuth).toHaveBeenCalledWith(
      expect.objectContaining({
        feature: "save-session",
        returnPath: "/(tabs)/(start-list)",
      }),
    );
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(mockSaveSessions).not.toHaveBeenCalled();
  });

  it("does nothing while sign-in state is still loading", async () => {
    mockRequireAuth.mockImplementation(() => null);
    await mount();
    await act(async () => {
      await lastCall(mockActionModal).onSaveAll();
    });
    expect(Alert.alert).not.toHaveBeenCalled();
  });

  it("confirms and saves the filtered athletes for a signed-in user", async () => {
    await mount();
    act(() => pillBar().onSelect("weightClass", "94kg"));

    await act(async () => {
      await lastCall(mockActionModal).onSaveAll();
    });
    const [title, , buttons] = itemAt(jest.mocked(Alert.alert).mock.calls, 0);
    expect(title).toBe("Save Sessions");
    const save = buttons?.find((b) => b.text === "Save");
    await act(async () => {
      await save?.onPress?.();
    });

    expect(mockSaveSessions).toHaveBeenCalledWith(
      [expect.objectContaining({ name: "Alex Moore" })],
      "Meet A",
      [],
    );
    expect(jest.mocked(Alert.alert)).toHaveBeenLastCalledWith(
      "Success",
      expect.any(String),
      expect.any(Array),
    );
  });

  it("says how many sessions were saved when only some could be", async () => {
    mockSaveSessions.mockResolvedValueOnce({ total: 3, saved: 2 });
    await mount();

    await act(async () => {
      await lastCall(mockActionModal).onSaveAll();
    });
    const [, , buttons] = itemAt(jest.mocked(Alert.alert).mock.calls, 0);
    await act(async () => {
      await buttons?.find((b) => b.text === "Save")?.onPress?.();
    });

    expect(jest.mocked(showToast)).toHaveBeenLastCalledWith({
      type: "error",
      message: "Saved 2 of 3 sessions. The rest could not be saved.",
    });
    expect(jest.mocked(Alert.alert)).toHaveBeenCalledTimes(1);
  });
});

describe("Start List premium actions", () => {

  it("sends a free user to the paywall from Add to Calendar", async () => {
    mockSubscription.isSubscribed = false;
    await mount();
    act(() => actions().onSaveToCalendar());
    expect(mockPush).toHaveBeenCalledWith({
      pathname: "/shared-screens/paywall",
      params: { from: "/(tabs)/(start-list)", feature: "add-to-calendar" },
    });
    expect(Alert.alert).not.toHaveBeenCalled();
  });

  it("tells the user, and never opens the paywall, while the subscription is unknown", async () => {
    mockSubscription.isSubscribed = null;
    await mount();
    await act(async () => {
      actions().onSaveToCalendar();
      actions().onCreateShareableSchedule();
      actions().onDownloadShareableSchedule();
    });
    expect(mockPush).not.toHaveBeenCalled();
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(jest.mocked(showToast)).toHaveBeenCalledTimes(3);
    expect(jest.mocked(showToast)).toHaveBeenCalledWith(
      expect.objectContaining({ type: "info", message: expect.stringContaining("subscription") }),
    );
  });

  it("asks a subscriber for a club or WSO before building a shareable schedule", async () => {
    await mount();
    await act(async () => {
      actions().onDownloadShareableSchedule();
    });
    expect(jest.mocked(showToast)).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining("Select a specific club") }),
    );
  });

  it("tells a subscriber there are no sessions to add when the schedule has none", async () => {
    await mount();
    act(() => actions().onSaveToCalendar());
    expect(jest.mocked(showToast)).toHaveBeenCalledWith({
      type: "info",
      message: "There are no sessions to add to calendar.",
    });
  });
});

describe("Start List schedule sharing", () => {
  async function mountForClub() {
    await mount({ createNodeMock: () => ({}) });
    act(() => clubModal().onSelectClub("Barbell Club"));
  }

  async function pressInAlert(label: string) {
    const buttons = itemAt(jest.mocked(Alert.alert).mock.calls, -1)[2] ?? [];
    act(() => {
      buttons.find(({ text }) => text === label)?.onPress?.();
    });
    await flushEffects();
  }

  it("shares the CSV only after the person accepts the athletes that are missing", async () => {
    jest.mocked(Sharing.isAvailableAsync).mockResolvedValueOnce(true);
    await mountForClub();
    act(() => actions().onDownloadShareableSchedule());
    await flushEffects();
    expect(Alert.alert).toHaveBeenCalledWith("Some Athletes Are Missing", expect.any(String), expect.any(Array), expect.any(Object));
    await pressInAlert("Cancel");
    expect(Sharing.shareAsync).not.toHaveBeenCalled();
    await pressInAlert("Share Anyway");
    expect(Sharing.shareAsync).toHaveBeenCalledWith("file:///x.csv", expect.objectContaining({ mimeType: "text/csv" }));
    expect(showToast).not.toHaveBeenCalled();
  });

  it("says why the CSV could not be shared", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    await mountForClub();
    act(() => actions().onDownloadShareableSchedule());
    await pressInAlert("Share Anyway");
    expect(showToast).toHaveBeenLastCalledWith({ type: "info", message: "Sharing is not available on this device." });

    const refusal = new Error("share sheet");
    jest.mocked(Sharing.isAvailableAsync).mockResolvedValueOnce(true);
    jest.mocked(Sharing.shareAsync).mockRejectedValueOnce(refusal);
    await pressInAlert("Share Anyway");
    expect(showToast).toHaveBeenLastCalledWith({ type: "error", message: "Failed to generate CSV. Please try again." });
    expect(error).toHaveBeenCalledWith("Error generating CSV:", refusal);
  });

  it("shares straight away when every athlete is on the schedule", async () => {
    const schedule = [
      {
        date: "Saturday, June 20",
        fullDate: "2026-06-20",
        sessions: [
          { id: "1", number: 1, startTime: "9:00 AM", weighInTime: "7:00 AM", platforms: [{ platform: "Red" as const, weightClass: "110kg" }] },
        ],
      },
    ];
    const athletes = [lifter({ name: "John Smith", club: "Barbell Club", session: { number: 1, platform: "Red" } })];
    jest.mocked(storedMeetData).mockImplementation(() =>
      Effect.succeed({ athletes, schedule, hasPackage: true, athletesSyncedAt: 0, lastSyncTime: 0 }),
    );
    jest.mocked(Sharing.isAvailableAsync).mockResolvedValueOnce(true);
    await mountForClub();
    act(() => actions().onDownloadShareableSchedule());
    await flushEffects();
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(Sharing.shareAsync).toHaveBeenCalledTimes(1);
  });

  it("captures the schedule images after the same question", async () => {
    await mountForClub();
    act(() => actions().onCreateShareableSchedule());
    expect(captureRef).not.toHaveBeenCalled();
    await pressInAlert("Share Anyway");
    await until(() => jest.mocked(captureRef).mock.calls.length === 2);
  });

  it("answers a save with its result", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    await mountForClub();
    act(() => actions().onSaveAll());
    await pressInAlert("Save");
    expect(mockSaveSessions).toHaveBeenCalledTimes(1);
    expect(Alert.alert).toHaveBeenLastCalledWith("Success", expect.any(String), expect.any(Array));

    const refusal = new Error("disk");
    mockSaveSessions.mockRejectedValueOnce(refusal);
    act(() => actions().onSaveAll());
    await pressInAlert("Save");
    expect(showToast).toHaveBeenLastCalledWith({ type: "error", message: "Failed to save sessions." });
    expect(error).toHaveBeenCalledWith("Error saving sessions:", refusal);
  });
});

describe("Start List row expansion", () => {
  const rowRenderedFor = (name: string) => {
    const { data, renderItem } = lastCall(mockFlashList);
    const index = data.findIndex((a) => a.name === name);
    return renderItem({ item: itemAt(data, index), index });
  };
  const scrollToIndex = jest.fn(async (_params: { index: number }) => {});
  const expand = (row: ReturnType<typeof rowRenderedFor>, name: string) => {
    const { data, ref } = lastCall(mockFlashList);
    const athlete = data.find((a) => a.name === name) ?? lifter({ name });
    if (ref) ref.current = { scrollToIndex };
    jest.useFakeTimers();
    try {
      row.props.onExpand(startListAthleteKey(athlete));
      jest.advanceTimersByTime(100);
    } finally {
      jest.useRealTimers();
    }
  };

  it("scrolls to the row's position after a filter moved it, from a row FlashList kept from before the filter", async () => {
    await mount();
    expect(shownNames()).toEqual(["Alex Moore", "Jane Doe", "John Smith"]);
    const rowFromBeforeFilter = rowRenderedFor("John Smith");

    act(() => pillBar().onSelect("weightClass", "110kg"));
    expect(shownNames()).toEqual(["Jane Doe", "John Smith"]);
    expand(rowFromBeforeFilter, "John Smith");

    expect(scrollToIndex).toHaveBeenCalledTimes(1);
    expect(itemAt(scrollToIndex.mock.calls, 0)[0]).toMatchObject({ index: 1 });
  });

  it("does not scroll for an athlete the filters no longer show", async () => {
    await mount();
    const rowFromBeforeFilter = rowRenderedFor("Alex Moore");

    act(() => pillBar().onSelect("weightClass", "110kg"));
    expand(rowFromBeforeFilter, "Alex Moore");

    expect(scrollToIndex).not.toHaveBeenCalled();
  });
});

describe("Start List row results link", () => {
  const seeAllResults = (name: string) => {
    const { data, renderItem } = lastCall(mockFlashList);
    const index = data.findIndex((a) => a.name === name);
    const athlete = itemAt(data, index);
    act(() => renderItem({ item: athlete, index }).props.onSeeAllResults({ name, membership: athlete.memberId }));
  };

  it("opens a subscriber's results", async () => {
    await mount();
    seeAllResults("Jane Doe");
    expect(mockPush).toHaveBeenCalledWith({
      pathname: "/shared-screens/athlete-results",
      params: { name: "Jane Doe", membership: expect.any(String) },
    });
  });

  it("sends a free user to the paywall and a signed-out user nowhere", async () => {
    mockSubscription.isSubscribed = false;
    await mount();
    seeAllResults("Jane Doe");
    expect(mockPush).toHaveBeenLastCalledWith({
      pathname: "/shared-screens/paywall",
      params: { from: "/(tabs)/(start-list)", feature: "athlete-results" },
    });

    mockPush.mockClear();
    mockRequireAuth.mockImplementation(() => false);
    seeAllResults("Jane Doe");
    expect(mockPush).not.toHaveBeenCalled();
  });
});

describe("Start List best-lift sort after a lapse", () => {
  it("falls back to A-Z when the subscription is no longer confirmed", async () => {
    loadBests.mockResolvedValue({
      "John Smith": { snatch_best: 150, cj_best: 180, total: 330 },
    });
    await mount();
    act(() => pillBar().onSelect("sort", "bestSnatch"));
    await flushEffects();
    expect(shownNames()[0]).toBe("John Smith");

    mockSubscription.isSubscribed = false;
    act(() => tree.update(<StartListScreen />));
    expect(pill("sort").value).toBe("");
    expect(shownNames()).toEqual(["Alex Moore", "Jane Doe", "John Smith"]);
  });
});

describe("Start List beside an athlete pane", () => {
  const paneAthlete = () => lastCall(mockAthletePane).athlete.name;
  const rowFor = (name: string) => {
    const { data, renderItem } = lastCall(mockFlashList);
    const index = data.findIndex((athlete) => athlete.name === name);
    return renderItem({ item: itemAt(data, index), index });
  };
  const resize = async (width: number) => {
    mockWindow.width = width;
    act(() => tree.update(<StartListScreen />));
    await flushEffects();
  };

  it("shows no pane on a phone", async () => {
    await mount();
    expect(mockAthletePane).not.toHaveBeenCalled();
    expect(rowFor("Jane Doe").type).toHaveProperty("name", "AthleteItem");
  });

  it("opens on the first athlete and drops one the search no longer matches", async () => {
    mockWindow.width = 857;
    await mount();
    expect(paneAthlete()).toBe("Alex Moore");

    search("jane");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    expect(paneAthlete()).toBe("Jane Doe");
  });

  const rowsScrolledToOnFold = async () => {
    const scrollToIndex = jest.fn(async (_params: { index: number }) => {});
    const { ref } = lastCall(mockFlashList);
    if (ref) ref.current = { scrollToIndex };
    await resize(393);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 150));
    });
    return scrollToIndex.mock.calls.map(([params]) => params.index);
  };

  it("gives the list column its own width folded and unfolded", async () => {
    const columnWidth = () =>
      tree.root.findAllByProps({ testID: "athlete-list-column" })[0]?.props.style.width;
    mockWindow.width = 951;
    await mount();
    expect(columnWidth()).toBe(475.5);
    await resize(466);
    expect(columnWidth()).toBe(466);
  });

  const scrollsOnSearch = async () => {
    await mount();
    const scrollToOffset = jest.fn();
    const { ref } = lastCall(mockFlashList);
    if (ref) ref.current = { scrollToOffset };
    search("smith");
    return scrollToOffset.mock.calls;
  };

  it("starts the list at the first match of a new search beside the pane", async () => {
    mockWindow.width = 857;
    expect(await scrollsOnSearch()).toEqual([[{ offset: 0, animated: false }]]);
    expect(lastCall(mockFlashList).maintainVisibleContentPosition).toEqual({ disabled: true });
  });

  it("leaves the list's position to the phone layout on a new search", async () => {
    mockWindow.width = 393;
    expect(await scrollsOnSearch()).toEqual([]);
    expect(lastCall(mockFlashList).maintainVisibleContentPosition).toBeUndefined();
  });

  it("still counts the first athlete as chosen by the list after a fold", async () => {
    mockWindow.width = 857;
    await mount();
    await resize(393);
    await resize(857);
    expect(lastCall(mockAthletePane).isAutomatic).toBe(true);
  });

  it("keeps the lifter picked for a shared name through a fold", async () => {
    mockWindow.width = 857;
    await mount();
    act(() => lastCall(mockAthletePane).onPickLifter({ lifter: "ohio" }));
    await resize(393);
    await resize(857);
    expect(lastCall(mockAthletePane).lifterPick).toEqual({ lifter: "ohio" });
  });

  it("scrolls to the athlete being read when the phone folds", async () => {
    mockWindow.width = 857;
    await mount();
    act(() => mockSelect.current?.(startListAthleteKey(lifter({ name: "John Smith" }))));
    expect(paneAthlete()).toBe("John Smith");
    expect(await rowsScrolledToOnFold()).toEqual([2]);
  });

  it("leaves the list where it was when nobody was picked", async () => {
    mockWindow.width = 857;
    await mount();
    expect(await rowsScrolledToOnFold()).toEqual([]);
  });
});

describe("Start List favorite clubs", () => {
  it("drops the Favorites filter when its last club is unstarred", async () => {
    await mount();
    act(() => clubModal().onToggleStarredClub("Lift House"));
    act(() => clubModal().onSelectClub("Favorites"));
    expect(shownNames()).toEqual(["Jane Doe"]);

    act(() => clubModal().onToggleStarredClub("Lift House"));
    expect(pill("club").value).toBe("");
    expect(shownNames()).toHaveLength(3);
  });
});
