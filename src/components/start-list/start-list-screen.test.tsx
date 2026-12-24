import React from "react";
import { Alert, Animated, Pressable, ScrollView, TextInput } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import StartListScreen from "@/components/start-list/StartListScreen";
import type { PillFilterConfig } from "@/components/ui/filters";
import type { LifterPick } from "@/lib/athlete-selection";
import type { LiftResult } from "@/data/types/athletes";
import { getMeetData } from "@/lib/database/meet-data-reads";
import { getLastYearBestsBatch } from "@/lib/start-list-api";
import { startListAthleteKey } from "@/lib/start-list-utils";
import { showToast } from "@/components/ui/Toast";
import { itemAt } from "@/test-support/checked-access";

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
jest.mock("@/components/ui/IconSymbol", () => ({ IconSymbol: () => null }));
jest.mock("@/components/ui/EmptyState", () => ({ EmptyState: () => null }));
jest.mock("@/lib/toast", () => ({ showToast: jest.fn() }));
jest.mock("@/components/ui/Toast", () => ({
  showToast: jest.requireMock("@/lib/toast").showToast,
}));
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
  useSavedSessions: () => ({ saveAllFromAthletes: mockSaveSessions }),
}));
jest.mock("@/contexts/ThemeContext", () => ({
  useTheme: () => ({ currentTheme: "light" }),
}));
jest.mock("@/hooks/useAuthGuard", () => ({
  useAuthGuard: () => ({ requireAuth: mockRequireAuth }),
}));
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush }),
  useNavigation: () => ({ setOptions: jest.fn() }),
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock("@/lib/database/meet-data-reads", () => ({ getMeetData: jest.fn() }));
jest.mock("@/lib/database/meet-data-saves", () => ({
  saveMeetAthletes: jest.fn(async () => {}),
  saveMeetSchedule: jest.fn(async () => {}),
}));
jest.mock("@/lib/database/queries", () => ({
  fetchAthletesWithSession: jest.fn(async () => []),
  fetchSchedule: jest.fn(async () => []),
}));
jest.mock("@/lib/networkUtils", () => ({
  isNetworkAvailable: jest.fn(async () => false),
}));
jest.mock("@/lib/start-list-api", () => ({
  getLastYearBestsBatch: jest.fn(async () => ({})),
  preloadYearBests: jest.fn(),
}));
jest.mock("@/lib/share-image", () => ({ captureViewAsPng: jest.fn() }));
jest.mock("@/lib/haptics", () => ({
  lightImpact: jest.fn(),
  successNotification: jest.fn(),
}));
jest.mock("@/utils/calendar", () => ({
  requestCalendarPermissions: jest.fn(),
  createCalendarEvents: jest.fn(),
  createCalendarEventsToCalendar: jest.fn(),
  getWritableCalendars: jest.fn(),
  resolvePreferredAndroidCalendar: jest.fn(),
  setPreferredAndroidCalendarId: jest.fn(),
}));
jest.mock("expo-file-system", () => ({ File: jest.fn(), Paths: { cache: "cache" } }));
jest.mock("expo-sharing", () => ({
  isAvailableAsync: jest.fn(async () => false),
  shareAsync: jest.fn(),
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

const flush = async () => {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  });
};

const lastCall = <T,>(mock: jest.Mock<null, [T]>): T => {
  const calls = mock.mock.calls;
  if (calls.length === 0) throw new Error("component was never rendered");
  return itemAt(calls, -1)[0];
};
const pillBar = () => lastCall(mockPillBar);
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

async function mount() {
  act(() => {
    tree = create(<StartListScreen />);
  });
  await flush();
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(getLastYearBestsBatch).mockResolvedValue({});
  mockMeet.selectedMeet = "Meet A";
  mockSubscription.isSubscribed = true;
  mockWindow.width = 393;
  mockRequireAuth.mockImplementation(() => true);
  jest.mocked(getMeetData).mockImplementation(async (meet: string) => ({
    athletes: ROSTERS[meet] ?? [],
    schedule: [],
    athletesSyncedAt: 0,
  }) as unknown as Awaited<ReturnType<typeof getMeetData>>);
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
    await flush();

    expect(pill("weightClass").value).toBe("");
    expect(pill("sort").value).toBe("");
    expect(shownNames()).toEqual(["Chris Park", "Sam Lee"]);
  });
});

describe("Start List search", () => {
  it("matches names word by word, ignoring order and stray spaces", async () => {
    await mount();
    search("Smith ");
    expect(shownNames()).toEqual(["John Smith"]);
    search("smith john");
    expect(shownNames()).toEqual(["John Smith"]);
    search("smith jane");
    expect(shownNames()).toEqual([]);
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
    jest.mocked(getLastYearBestsBatch).mockResolvedValue({
      "Jane Doe": { bestSnatch: 90, bestCJ: 110, bestTotal: 200 },
      "Alex Moore": { bestSnatch: 120, bestCJ: 150, bestTotal: 270 },
    });
    await mount();
    act(() => pillBar().onSelect("sort", "bestSnatch"));
    await flush();
    expect(mockPush).not.toHaveBeenCalled();
    expect(pill("sort").value).toBe("bestSnatch");
    expect(shownNames()).toEqual(["Alex Moore", "Jane Doe", "John Smith"]);
  });

  it("looks up only matching athletes and includes newly visible names when a filter clears", async () => {
    jest.mocked(getLastYearBestsBatch).mockImplementation(async (names) => {
      const totals = new Map([["John Smith", 250], ["Jane Doe", 300], ["Alex Moore", 200]]);
      return Object.fromEntries(names.map((name) => [
        name, { bestSnatch: 0, bestCJ: 0, bestTotal: totals.get(name) ?? 0 },
      ]));
    });
    await mount();
    act(() => lastCall(mockClubModal).onSelectClub("Barbell Club"));
    act(() => pillBar().onSelect("sort", "bestTotal"));
    await flush();

    expect(getLastYearBestsBatch).toHaveBeenCalledTimes(1);
    expect(getLastYearBestsBatch).toHaveBeenCalledWith(["John Smith", "Alex Moore"]);
    expect(shownNames()).toEqual(["John Smith", "Alex Moore"]);

    act(() => lastCall(mockClubModal).onSelectClub(""));
    await flush();
    expect(shownNames()).toEqual(["Jane Doe", "John Smith", "Alex Moore"]);
  });

  it("skips a search with no matches and sorts just the athletes matching the next search", async () => {
    await mount();
    search("No such name");
    act(() => pillBar().onSelect("sort", "bestCJ"));
    await flush();
    expect(getLastYearBestsBatch).not.toHaveBeenCalled();

    search("smith");
    await flush();
    expect(getLastYearBestsBatch).toHaveBeenCalledWith(["John Smith"]);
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
  const actions = () => lastCall(mockActionModal);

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
      await actions().onCreateShareableSchedule();
      await actions().onDownloadShareableSchedule();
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
      await actions().onDownloadShareableSchedule();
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
    jest.mocked(getLastYearBestsBatch).mockResolvedValue({
      "John Smith": { bestSnatch: 150, bestCJ: 180, bestTotal: 330 },
    });
    await mount();
    act(() => pillBar().onSelect("sort", "bestSnatch"));
    await flush();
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
    await flush();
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
    const clubModal = () => lastCall(mockClubModal);
    act(() => clubModal().onToggleStarredClub("Lift House"));
    act(() => clubModal().onSelectClub("Favorites"));
    expect(shownNames()).toEqual(["Jane Doe"]);

    act(() => clubModal().onToggleStarredClub("Lift House"));
    expect(pill("club").value).toBe("");
    expect(shownNames()).toHaveLength(3);
  });
});
