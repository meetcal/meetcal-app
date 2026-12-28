import * as Effect from "effect/Effect";
import React from "react";
import { RefreshControl, Text } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import ScheduleScreen from "@/app/(tabs)/(index)/index";
import type { MeetsListState } from "@/lib/meets-list-state";
import { showToast } from "@/lib/toast";
import type { MeetSelectionModalProps } from "@/types/schedule";
import { deferred, flushEffects } from "@/test-support/async";

let mockOnboardingMounts = 0;
let mockOnboardingUnmounts = 0;
jest.mock("@/components/schedule/OnboardingView", () => {
  const { Text: MockText } = jest.requireActual<typeof import("react-native")>("react-native");
  const { useEffect } = jest.requireActual<typeof import("react")>("react");
  return {
    OnboardingView: ({ visible }: { visible: boolean }) => {
      useEffect(() => {
        mockOnboardingMounts += 1;
        return () => {
          mockOnboardingUnmounts += 1;
        };
      }, []);
      return visible ? <MockText>Onboarding</MockText> : null;
    },
  };
});
jest.mock("@/lib/onboarding", () => ({
  ...jest.requireActual<typeof import("@/lib/onboarding")>("@/lib/onboarding"),
  onboardingComplete: jest.requireActual<typeof import("effect/Effect")>("effect/Effect").succeed(false),
}));
jest.mock("@/components/schedule/ScheduleSkeleton", () => {
  const { Text: MockText } = jest.requireActual<typeof import("react-native")>("react-native");
  return { ScheduleSkeleton: ({ label }: { label: string }) => <MockText>{label}</MockText> };
});
jest.mock("@/components/schedule/DayView", () => ({ DayView: () => null }));
const mockPickerState = jest.fn();
let mockPick: MeetSelectionModalProps["onSelectMeet"] | null = null;
const mockMeetSelected = jest.fn<Effect.Effect<void, Error>, [string]>();
jest.mock("@/components/schedule/MeetSelectionModal", () => ({
  MeetSelectionModal: ({ meetsState, onSelectMeet }: MeetSelectionModalProps) => {
    mockPickerState(meetsState);
    mockPick = onSelectMeet;
    return null;
  },
}));
const mockStartupReport = jest.fn();
jest.mock("@/hooks/useStartupScreenReport", () => ({
  useStartupScreenReport: (state: unknown) => {
    mockStartupReport(state);
    return jest.fn();
  },
}));
jest.mock("@/components/schedule/PageIndicator", () => ({ PageIndicator: () => null }));
jest.mock("@/components/schedule/VersionAnnouncement", () => ({ VersionAnnouncement: () => null }));
jest.mock("@/components/saved/NextSessionCard", () => ({ NextSessionCard: () => null }));
jest.mock("@/lib/toast", () => ({ showToast: jest.fn() }));
jest.mock("@/components/ui/EmptyState", () => {
  const { Text: MockText } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    EmptyState: ({ title, onActionPress }: { title: string; onActionPress: () => void }) => (
      <MockText onPress={onActionPress}>{title}</MockText>
    ),
  };
});
jest.mock("@/contexts/SavedSessionsContext", () => ({
  useSavedSessions: () => ({ savedSessions: [] }),
}));

let mockMeet: {
  isLoading: boolean;
  meetsState?: MeetsListState;
  selectedMeet: string | null;
  meetDetails: { time: { timeZoneIdentifier: string; abbreviation: string } } | null;
} = { isLoading: false, selectedMeet: null, meetDetails: null };
let mockAvailableMeets: unknown[] = [];
const mockRefreshAvailableMeets = jest.fn(async () => {});
jest.mock("@/contexts/SelectedMeetContext", () => ({
  useSelectedMeet: () => ({
    ...mockMeet,
    availableMeets: mockAvailableMeets,
    meetSelected: (meet: string) => mockMeetSelected(meet),
    availableMeetsRefreshed: jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(() => mockRefreshAvailableMeets()),
  }),
}));

let mockSchedule: { schedule: unknown[]; isLoading: boolean; loadError: string | null } = {
  schedule: [],
  isLoading: false,
  loadError: null,
};
const mockRefreshSchedule = jest.fn();
jest.mock("@/hooks/useScheduleData", () => ({
  useScheduleData: () => ({
    ...mockSchedule,
    initialScrollIndex: 0,
    refreshSchedule: () => mockRefreshSchedule(),
    scheduleRefreshed: jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(async () => {}),
  }),
}));
jest.mock("@/hooks/useUpcomingMeets", () => ({ useUpcomingMeets: () => ({ upcomingMeets: [] }) }));
jest.mock("@/hooks/usePaginatedSchedule", () => ({
  usePaginatedSchedule: () => ({
    currentPage: 0,
    pageWidth: 390,
    flatListRef: { current: null },
    handlePageChange: jest.fn(),
    onViewableItemsChanged: jest.fn(),
    onMomentumScrollEnd: jest.fn(),
    viewabilityConfig: {},
  }),
}));
let mockIsOffline = false;
jest.mock("@/hooks/useIsOffline", () => ({ useIsOffline: () => ({ isOffline: mockIsOffline, hasChecked: true }) }));
jest.mock("@/hooks/useScreenInsets", () => ({
  useScreenHorizontalInsets: () => ({ paddingLeft: 0, paddingRight: 0 }),
}));
jest.mock("@/lib/database/offline-store-index", () => ({ offlineStoreReady: jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(async () => {}) }));
jest.mock("@/lib/e2e", () => ({ isMaestroE2E: () => false }));
jest.mock("@/hooks/useAuthGuard", () => ({
  useAuthGuard: () => ({ isAuthenticated: false, authState: false, notifyAuthPending: jest.fn() }),
}));
jest.mock("expo-router", () => ({
  useNavigation: () => ({ setOptions: jest.fn() }),
  usePathname: () => "/(tabs)/(index)",
  useRouter: () => ({ push: jest.fn() }),
}));

function texts(renderer: ReactTestRenderer): string[] {
  return renderer.root.findAllByType(Text).map((node) => String(node.props.children));
}

async function rerender(renderer: ReactTestRenderer): Promise<void> {
  await act(async () => {
    renderer.update(<ScheduleScreen />);
  });
  await flushEffects();
}

describe("Schedule onboarding", () => {
  beforeEach(() => {
    mockOnboardingMounts = 0;
    mockOnboardingUnmounts = 0;
    mockMeet = { isLoading: false, selectedMeet: null, meetDetails: null };
    mockSchedule = { schedule: [], isLoading: false, loadError: null };
  });

  it("stays mounted while a meet and its schedule load under it", async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<ScheduleScreen />);
    });
    await flushEffects();
    expect(texts(renderer)).toContain("Onboarding");

    mockMeet = { ...mockMeet, isLoading: true };
    await rerender(renderer);
    expect(texts(renderer)).toContain("Loading meets...");

    mockMeet = {
      isLoading: false,
      selectedMeet: "Nationals",
      meetDetails: { time: { timeZoneIdentifier: "America/New_York", abbreviation: "EDT" } },
    };
    mockSchedule = { schedule: [], isLoading: true, loadError: null };
    await rerender(renderer);
    expect(texts(renderer)).toContain("Loading schedule...");

    mockSchedule = { schedule: [], isLoading: false, loadError: null };
    await rerender(renderer);

    expect(texts(renderer)).toContain("Onboarding");
    expect(mockOnboardingMounts).toBe(1);
    expect(mockOnboardingUnmounts).toBe(0);
  });
});

describe("the Schedule tab and the meets list", () => {
  const NATIONALS = {
    selectedMeet: "Nationals",
    meetDetails: { time: { timeZoneIdentifier: "America/New_York", abbreviation: "EDT" } },
  };

  const mountTab = async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<ScheduleScreen />);
    });
    await flushEffects();
    return renderer;
  };

  const openTab = async () => {
    const renderer = await mountTab();
    const shown = texts(renderer);
    act(() => renderer.unmount());
    return shown;
  };

  beforeEach(() => {
    mockMeet = { isLoading: false, selectedMeet: null, meetDetails: null };
    mockSchedule = { schedule: [], isLoading: false, loadError: null };
    mockAvailableMeets = [];
    mockIsOffline = false;
    mockPickerState.mockClear();
    mockStartupReport.mockClear();
    mockRefreshAvailableMeets.mockClear();
  });

  it.each<[string, MeetsListState, (tab: ReactTestRenderer) => void]>([
    ["Retry", "failed", (tab) => tab.root.findByProps({ children: "Couldn't Load the Meets List" }).props.onPress()],
    ["Try Again", "ready", (tab) => tab.root.findByProps({ children: "No Meets Available" }).props.onPress()],
    ["a pull", "failed", (tab) => tab.root.findByType(RefreshControl).props.onRefresh()],
  ])("asks for the meets again on %s", async (_case, meetsState, ask) => {
    mockMeet = { ...mockMeet, meetsState };
    const tab = await mountTab();
    expect(mockRefreshAvailableMeets).not.toHaveBeenCalled();
    await act(async () => ask(tab));
    expect(mockRefreshAvailableMeets).toHaveBeenCalledTimes(1);
    act(() => tab.unmount());
  });

  it("asks for the schedule again on Retry when it failed to load", async () => {
    mockMeet = { ...mockMeet, ...NATIONALS };
    mockSchedule = { ...mockSchedule, loadError: "down" };
    const tab = await mountTab();
    act(() => {
      tab.root.findByProps({ children: "Couldn't Load the Schedule" }).props.onPress();
    });
    expect(mockRefreshSchedule).toHaveBeenCalledTimes(1);
    act(() => tab.unmount());
  });

  it.each<[MeetsListState, boolean, string]>([
    ["ready", false, "No Meets Available"],
    ["ready", true, "You're Offline"],
    ["failed", false, "Couldn't Load the Meets List"],
    ["failed", true, "You're Offline"],
  ])("with no meets, the list %s and offline %s, says %s", async (meetsState, isOffline, title) => {
    mockMeet = { ...mockMeet, meetsState };
    mockIsOffline = isOffline;
    expect(await openTab()).toContain(title);
    expect(mockPickerState).toHaveBeenLastCalledWith(meetsState);
  });

  it.each<[string, () => Effect.Effect<void, Error>, number]>([
    ["is stored", () => Effect.void, 0],
    ["cannot be stored", () => Effect.fail(new Error("disk")), 1],
    ["hits a bug", () => Effect.die(new TypeError("bug")), 1],
  ])("shows the skeleton while another meet opens, and the schedule again when the pick %s", async (_case, end, toasts) => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    jest.mocked(showToast).mockClear();
    const answer = deferred();
    mockMeetSelected.mockReturnValue(Effect.promise(() => answer.promise).pipe(Effect.andThen(Effect.suspend(end))));
    mockMeet = { ...mockMeet, ...NATIONALS };
    const tab = await mountTab();

    act(() => void Effect.runFork(mockPick!("Arnold")));
    expect(mockMeetSelected).toHaveBeenCalledWith("Arnold");
    expect(texts(tab)).toContain("Loading schedule...");

    await act(async () => answer.resolve());
    expect(texts(tab)).toContain("No Schedule Yet");
    expect(jest.mocked(showToast).mock.calls).toEqual(
      Array.from({ length: toasts }, () => [{ type: "error", message: "Failed to update selected meet." }]),
    );
    error.mockRestore();
    act(() => tab.unmount());
  });

  it("does not call a list it has missing when offline with no upcoming meets", async () => {
    mockAvailableMeets = [{ name: "Last Year's Nationals" }];
    mockMeet = { ...mockMeet, meetsState: "ready" };
    mockIsOffline = true;
    expect(await openTab()).toContain("No Meets Available");
  });

  it.each<[string, Partial<typeof mockMeet>, string | null, boolean]>([
    ["the list failed and no meet is open", { meetsState: "failed" }, null, true],
    ["the list answered with no meets", { meetsState: "ready" }, null, false],
    ["the list failed under an open meet", { meetsState: "failed", ...NATIONALS }, null, false],
    ["the schedule of an open meet failed", { meetsState: "ready", ...NATIONALS }, "down", true],
  ])("reports to the startup timing when %s", async (_case, meet, loadError, loadFailed) => {
    mockSchedule = { ...mockSchedule, loadError };
    mockMeet = { ...mockMeet, ...meet };
    await openTab();
    expect(mockStartupReport).toHaveBeenLastCalledWith(expect.objectContaining({ loadFailed }));
  });
});
