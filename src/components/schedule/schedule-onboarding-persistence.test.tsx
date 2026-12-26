import React from "react";
import { Text } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import ScheduleScreen from "@/app/(tabs)/(index)/index";
import type { MeetsListState } from "@/lib/meets-list-state";
import { flushEffects } from "@/test-support/async";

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
  checkOnboardingComplete: jest.fn(async () => false),
}));
jest.mock("@/components/schedule/ScheduleSkeleton", () => {
  const { Text: MockText } = jest.requireActual<typeof import("react-native")>("react-native");
  return { ScheduleSkeleton: ({ label }: { label: string }) => <MockText>{label}</MockText> };
});
jest.mock("@/components/schedule/DayView", () => ({ DayView: () => null }));
const mockPickerState = jest.fn();
jest.mock("@/components/schedule/MeetSelectionModal", () => ({
  MeetSelectionModal: ({ meetsState }: { meetsState: MeetsListState }) => {
    mockPickerState(meetsState);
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
  return { EmptyState: ({ title }: { title: string }) => <MockText>{title}</MockText> };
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
jest.mock("@/contexts/SelectedMeetContext", () => ({
  useSelectedMeet: () => ({
    ...mockMeet,
    availableMeets: mockAvailableMeets,
    setSelectedMeet: jest.fn(),
    refreshAvailableMeets: jest.fn(async () => {}),
  }),
}));

let mockSchedule: { schedule: unknown[]; isLoading: boolean } = { schedule: [], isLoading: false };
jest.mock("@/hooks/useScheduleData", () => ({
  useScheduleData: () => ({
    ...mockSchedule,
    loadError: null,
    initialScrollIndex: 0,
    refreshSchedule: jest.fn(async () => {}),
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
jest.mock("@/lib/database/offline-store-index", () => ({ initStore: jest.fn() }));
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
    mockSchedule = { schedule: [], isLoading: false };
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
    mockSchedule = { schedule: [], isLoading: true };
    await rerender(renderer);
    expect(texts(renderer)).toContain("Loading schedule...");

    mockSchedule = { schedule: [], isLoading: false };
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

  const openTab = async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<ScheduleScreen />);
    });
    await flushEffects();
    const shown = texts(renderer);
    act(() => renderer.unmount());
    return shown;
  };

  beforeEach(() => {
    mockMeet = { isLoading: false, selectedMeet: null, meetDetails: null };
    mockSchedule = { schedule: [], isLoading: false };
    mockAvailableMeets = [];
    mockIsOffline = false;
    mockPickerState.mockClear();
    mockStartupReport.mockClear();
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

  it("does not call a list it has missing when offline with no upcoming meets", async () => {
    mockAvailableMeets = [{ name: "Last Year's Nationals" }];
    mockMeet = { ...mockMeet, meetsState: "ready" };
    mockIsOffline = true;
    expect(await openTab()).toContain("No Meets Available");
  });

  it.each<[string, Partial<typeof mockMeet>, boolean]>([
    ["the list failed and no meet is open", { meetsState: "failed" }, true],
    ["the list answered with no meets", { meetsState: "ready" }, false],
    ["the list failed under an open meet", { meetsState: "failed", ...NATIONALS }, false],
  ])("reports to the startup timing when %s", async (_case, meet, loadFailed) => {
    mockMeet = { ...mockMeet, ...meet };
    await openTab();
    expect(mockStartupReport).toHaveBeenLastCalledWith(expect.objectContaining({ loadFailed }));
  });
});
