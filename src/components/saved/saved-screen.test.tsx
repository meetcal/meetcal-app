import React from "react";
import { Alert, StyleSheet } from "react-native";
import { act, create } from "react-test-renderer";

import SavedScreen from "@/app/(tabs)/(saved)/index";
import type { SavedSession } from "@/lib/saved-sessions-store";
import { itemAt } from "@/test-support/checked-access";
import { showToast } from "@/lib/toast";
import { flushEffects } from "@/test-support/async";
import { renderTree } from "@/test-support/render";

const mockLoadSessions = jest.fn(async () => undefined);
const mockResetAllSessions = jest.fn(async (_meet?: string) => true);
let mockSavedSessions: SavedSession[] = [];
let mockIsLoading = false;
jest.mock("@/contexts/SavedSessionsContext", () => ({
  useSavedSessions: () => ({
    savedSessions: mockSavedSessions,
    isLoading: mockIsLoading,
    authExpired: false,
    syncFailed: false,
    sessionsLoaded: jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(mockLoadSessions),
    sessionsReset: (meet?: string) => jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(() => mockResetAllSessions(meet)),
  }),
}));

let mockAvailableMeets: { name: string }[] = [];
jest.mock("@/contexts/SelectedMeetContext", () => ({
  useSelectedMeet: () => ({
    selectedMeet: "Ended Meet",
    availableMeets: mockAvailableMeets,
    meetDetails: null,
  }),
}));
jest.mock("@/contexts/SubscriptionContext", () => ({
  useSubscription: () => ({ isSubscribed: true, isLoading: false }),
}));
jest.mock("@clerk/expo", () => ({ useUser: () => ({ user: null, isLoaded: false }) }));
jest.mock("@/hooks/useAuthGuard", () => ({ useAuthGuard: () => ({ requireAuth: () => true }) }));
const mockExportSessions = jest.fn();
jest.mock("@/hooks/useCalendarSessionsExport", () => ({
  useCalendarSessionsExport: () => ({
    exportSessions: mockExportSessions,
    picker: { visible: false, destinations: [], onClose: jest.fn(), onSelect: jest.fn(), isLoading: false },
  }),
}));
let mockScheduleLoadError: string | null = null;
jest.mock("@/hooks/saved-sessions/useSavedScheduleLookup", () => ({
  useSavedScheduleLookup: () => ({
    sessionLookupByMeet: new Map(),
    isLoading: false,
    loadError: mockScheduleLoadError,
  }),
}));
const mockSetOptions = jest.fn();
jest.mock("expo-router", () => {
  const { useEffect } = jest.requireActual("react");
  return {
    useFocusEffect: (effect: () => void) => useEffect(() => effect(), [effect]),
    useNavigation: () => ({ setOptions: mockSetOptions }),
    useRouter: () => ({ push: jest.fn() }),
  };
});
jest.mock("@/hooks/useScreenInsets", () => ({ useScreenHorizontalInsets: () => ({}) }));
jest.mock("@/components/saved/NextSessionCard", () => ({ NextSessionCard: () => null }));
jest.mock("@/components/calendar/CalendarDestinationPickerModal", () => ({
  CalendarDestinationPickerModal: () => null,
}));
jest.mock("@/lib/posthog", () => ({ posthog: { capture: jest.fn() } }));
jest.mock("@/components/ui/EmptyState", () => ({ EmptyState: () => null }));
jest.mock("@/lib/toast", () => ({ showToast: jest.fn() }));

const SESSION: SavedSession = {
  id: "Ended-Meet-1-Red",
  meet: "Ended Meet" as never,
  sessionNumber: 1,
  platform: "Red",
  weightClass: "71kg",
  startTime: "10:00 AM",
  weighInTime: "8:00 AM",
  date: "2026-10-10",
};

function headerHandler(index: number, label: string): () => void {
  const options = mockSetOptions.mock.calls.at(-1)?.[0] ?? {};
  if (options.unstable_headerRightItems) {
    return options.unstable_headerRightItems()[index].onPress;
  }
  const header = create(options.headerRight());
  return itemAt(header.root.findAllByProps({ accessibilityLabel: label }), 0).props.onPress;
}

function resetHandler(): () => void {
  return headerHandler(1, "Delete All Saved Sessions");
}

async function render() {
  const tree = renderTree(<SavedScreen />);
  await flushEffects();
  return tree;
}

describe("Saved tab", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, "warn").mockImplementation(() => {});
    mockSavedSessions = [SESSION];
    mockAvailableMeets = [{ name: "Another Meet" }];
    mockScheduleLoadError = null;
    mockIsLoading = false;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("shows the selected meet's sessions after the meet leaves the meets list (#269)", async () => {
    const tree = await render();
    const texts = tree.root
      .findAll((node) => typeof node.type === "string")
      .flatMap((node) => node.children.filter((child): child is string => typeof child === "string"));
    expect(texts.join(" ")).toContain("71kg");
    expect(tree.root.findAllByProps({ testID: "saved-empty-state" })).toHaveLength(0);
  });

  it("gives a saved athlete's name the row's free width, so its last word is never cut (#901)", async () => {
    mockSavedSessions = [{ ...SESSION, athleteNames: ["Avery Novak"] }];
    const tree = await render();
    const name = tree.root.find((node) => typeof node.type === "string" && node.props.children === "Avery Novak");
    expect(StyleSheet.flatten(name.props.style)).toMatchObject({ flex: 1 });
  });

  it.each([
    ["with saved sessions", [SESSION]],
    ["with nothing saved", []],
  ])("offers coaches Atlas below the list %s", async (_label, sessions) => {
    mockSavedSessions = sessions;
    const tree = await render();

    expect(tree.root.findAllByProps({ testID: "atlas-hook-app_coach_view" }).length).toBeGreaterThan(0);
  });

  it("leaves the Atlas link out while saved sessions are still loading", async () => {
    mockSavedSessions = [];
    mockIsLoading = true;
    const tree = await render();

    expect(tree.root.findAllByProps({ testID: "saved-loading-state" }).length).toBeGreaterThan(0);
    expect(tree.root.findAllByProps({ testID: "atlas-hook-app_coach_view" })).toHaveLength(0);
  });

  it.each([
    [true, { type: "success", message: "All saved sessions for this meet have been reset." }],
    [false, { type: "error", message: "Failed to reset saved sessions." }],
  ])("asks to reset offline, with no Clerk user, resets through the hook (#287) and says how it went (%s)", async (isReset, toast) => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    mockResetAllSessions.mockResolvedValueOnce(isReset);
    await render();

    await act(async () => {
      resetHandler()();
    });

    expect(alert).toHaveBeenCalledTimes(1);
    const buttons = itemAt(alert.mock.calls, 0)[2];
    await act(async () => {
      buttons?.find((button) => button.text === "Reset")?.onPress?.();
    });
    expect(mockResetAllSessions).toHaveBeenCalledWith("Ended Meet");
    expect(showToast).toHaveBeenLastCalledWith(toast);
  });

  it("loads the list when the tab is opened and again on each pull", async () => {
    const tree = await render();
    expect(mockLoadSessions).toHaveBeenCalledTimes(1);

    const { refreshControl } = tree.root.find((node) => node.props.refreshControl !== undefined).props;
    await act(async () => refreshControl.props.onRefresh());
    expect(mockLoadSessions).toHaveBeenCalledTimes(2);
  });

  it("says the schedule could not load instead of calling the sessions untimed", async () => {
    mockScheduleLoadError = "Network request failed";
    await render();

    await act(async () => {
      headerHandler(0, "Add to Calendar")();
    });

    expect(mockExportSessions).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith({
      type: "error",
      message: "Couldn't load this meet's schedule, so its sessions can't be added yet. Check your connection and try again.",
    });
  });
});
