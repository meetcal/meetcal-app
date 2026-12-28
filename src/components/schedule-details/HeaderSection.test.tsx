import * as StoreReview from "expo-store-review";
import React from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Text } from "react-native";
import { act, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import type { Meet } from "@/data/types/meet";
import type { Schedule } from "@/types/schedule";
import HeaderSection from "@/components/schedule-details/HeaderSection";
import { showToast } from "@/lib/toast";
import { itemAt } from "@/test-support/checked-access";
import { flushEffects } from "@/test-support/async";
import { renderTree } from "@/test-support/render";

const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock("expo-store-review", () => ({ isAvailableAsync: jest.fn(async () => true), requestReview: jest.fn(async () => {}) }));
jest.mock("@/utils/calendar", () => ({}));
let mockSignedIn = true;
jest.mock("@/hooks/useAuthGuard", () => ({
  useAuthGuard: () => ({ requireAuth: () => mockSignedIn }),
}));
let mockSubscribed: boolean | null = true;
jest.mock("@/contexts/SubscriptionContext", () => ({
  useSubscription: () => ({ isSubscribed: mockSubscribed, isLoading: false }),
}));
jest.mock("@/lib/toast", () => ({ showToast: jest.fn() }));
const mockExportSessions = jest.fn();
jest.mock("@/hooks/useCalendarSessionsExport", () => ({
  useCalendarSessionsExport: () => ({
    exportSessions: mockExportSessions,
    picker: { visible: false, destinations: [], isLoading: false, onClose: jest.fn(), onSelect: jest.fn() },
  }),
}));
const mockSaveSession = jest.fn(async () => false);
const mockRemoveSession = jest.fn(async (_id: string) => true);
let mockIsSaved = false;
jest.mock("@/contexts/SavedSessionsContext", () => ({
  useSavedSessions: () => ({
    sessionSaved: () => jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(mockSaveSession),
    sessionRemoved: (id: string) => jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(() => mockRemoveSession(id)),
    isSessionSaved: () => mockIsSaved,
  }),
}));

function meetIn(name: string, abbreviation: string, timeZoneIdentifier = ""): Meet {
  return { name, time: { abbreviation, timeZoneIdentifier } } as unknown as Meet;
}

let mockSelection: { meetDetails: Meet | null; availableMeets: Meet[] };
jest.mock("@/contexts/SelectedMeetContext", () => ({
  useSelectedMeet: () => mockSelection,
}));

async function render(
  meet: string,
  { sessionFullDate = "2099-06-20", platformStartTime = "9:00 AM", currentSchedule = [] as Schedule } = {},
): Promise<ReactTestRenderer> {
  const renderer = renderTree(
    <HeaderSection
      sessionNumber="3"
      platform="Red"
      weightClass="W71"
      startTime="9:00 AM"
      meet={meet}
      currentSchedule={currentSchedule}
      sessionId="s-3"
      sessionDate="2099-06-20"
      sessionWeightClass="W71"
      platformStartTime={platformStartTime}
      platformWeighInTime="7:00 AM"
      sessionFullDate={sessionFullDate}
    />,
  );
  await flushEffects();
  return renderer;
}

function pressText(renderer: ReactTestRenderer, label: string) {
  const textOf = (node: ReactTestInstance): string =>
    ([] as unknown[]).concat(node.props.children).filter((c) => typeof c === "string").join("");
  const button = renderer.root
    .findAll((node) => typeof node.props.onPress === "function")
    .find((node) => node.findAllByType(Text).some((text) => textOf(text).trim() === label));
  if (!button) throw new Error(`no button "${label}"`);
  act(() => {
    button.props.onPress();
  });
}

async function summaryFor(meet: string, sessionFullDate?: string): Promise<string> {
  const renderer = await render(meet, { sessionFullDate });
  const first = itemAt(renderer.root.findAllByType(Text), 0);
  return ([] as unknown[]).concat(first.props.children).join("");
}

describe("HeaderSection time-zone label", () => {
  const selected = meetIn("Selected Open", "MDT", "America/Denver");
  const other = meetIn("Other Open", "EST", "America/Cancun");

  it("uses the shown meet's zone, not the selected meet's, for another meet", async () => {
    mockSelection = { meetDetails: selected, availableMeets: [selected, other] };
    await expect(summaryFor("Other Open")).resolves.toBe("Session 3 • 9:00 AM EST");
  });

  it("reads TBD, with no stray zone, for a row the schedule has not timed", async () => {
    mockSelection = { meetDetails: selected, availableMeets: [selected, other] };
    const renderer = await render("Selected Open", { platformStartTime: "" });
    const first = itemAt(renderer.root.findAllByType(Text), 0);
    expect(([] as unknown[]).concat(first.props.children).join("")).toBe("Session 3 • TBD");
  });

  it("omits the label when the shown meet is not known", async () => {
    mockSelection = { meetDetails: selected, availableMeets: [selected] };
    await expect(summaryFor("Unlisted Open")).resolves.toBe("Session 3 • 9:00 AM");
  });

  it("omits the label when the shown meet's zone is unknown", async () => {
    const unknownZone = {
      ...meetIn("Unknown Zone Open", "EDT", "America/New_York"),
      timeZoneUnknown: true,
    } as Meet;
    mockSelection = { meetDetails: unknownZone, availableMeets: [unknownZone] };
    await expect(summaryFor("Unknown Zone Open")).resolves.toBe("Session 3 • 9:00 AM");
  });
});

describe("HeaderSection time-zone label across a DST change", () => {
  const newYork = meetIn("Fall Open", "EDT", "America/New_York");

  it("labels a session after the change with the zone then in force", async () => {
    mockSelection = { meetDetails: newYork, availableMeets: [newYork] };
    await expect(summaryFor("Fall Open", "2026-10-31")).resolves.toBe("Session 3 • 9:00 AM EDT");
    await expect(summaryFor("Fall Open", "2026-11-02")).resolves.toBe("Session 3 • 9:00 AM EST");
  });
});

describe("HeaderSection Add to Calendar", () => {
  const meet = meetIn("Selected Open", "EDT", "America/New_York");

  beforeEach(() => {
    jest.clearAllMocks();
    mockSignedIn = true;
    mockSubscribed = true;
    mockSelection = { meetDetails: meet, availableMeets: [meet] };
  });

  it("adds the session for a signed-in subscriber", async () => {
    pressText(await render("Selected Open"), "Add to Calendar");
    expect(mockExportSessions).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          date: "2099-06-20",
          startTime: "9:00 AM",
          weighInTime: "7:00 AM",
          sessionNumber: "3",
          platform: "Red",
          meet: "Selected Open",
        }),
      ],
      { confirm: false },
    );
  });

  it("asks a signed-out user to sign in and writes nothing", async () => {
    mockSignedIn = false;
    pressText(await render("Selected Open"), "Add to Calendar");
    expect(mockExportSessions).not.toHaveBeenCalled();
  });

  it("sends a free user to the paywall and writes nothing", async () => {
    mockSubscribed = false;
    pressText(await render("Selected Open"), "Add to Calendar");
    expect(mockExportSessions).not.toHaveBeenCalled();
    expect(mockPush).toHaveBeenCalledWith({
      pathname: "/shared-screens/paywall",
      params: expect.objectContaining({ feature: "add-to-calendar" }),
    });
  });

  it.each([
    ["asks for a store review after the first save", true, 1],
    ["does not ask for a review when the save failed", false, 0],
  ])("%s", async (_name, isSaved, requests) => {
    await AsyncStorage.clear();
    jest.mocked(StoreReview.requestReview).mockClear();
    mockSaveSession.mockResolvedValueOnce(isSaved);
    const session = { id: "s-3", number: 3, startTime: "9:00 AM", weighInTime: "7:00 AM", platforms: [{ platform: "Red" as const, weightClass: "W71" }] };
    const renderer = await render("Selected Open", {
      currentSchedule: [{ date: "June 20, 2099", fullDate: "2099-06-20", sessions: [session] }],
    });

    pressText(renderer, "Save Session");
    await flushEffects();

    expect(mockSaveSession).toHaveBeenCalled();
    expect(StoreReview.requestReview).toHaveBeenCalledTimes(requests);
  });

  it.each([
    [true, { type: "success", message: "Session 3 removed from your list" }],
    [false, { type: "error", message: "Failed to remove saved session. Please try again." }],
  ])("says whether a saved session was removed (%s)", async (isRemoved, toast) => {
    mockIsSaved = true;
    mockRemoveSession.mockResolvedValueOnce(isRemoved);
    pressText(await render("Selected Open"), "Unsave Session");
    await flushEffects();
    mockIsSaved = false;

    expect(mockRemoveSession).toHaveBeenCalledWith("s-3");
    expect(showToast).toHaveBeenLastCalledWith(toast);
  });

  it("does not try to write a session the schedule has not timed yet", async () => {
    pressText(await render("Selected Open", { platformStartTime: "" }), "Add to Calendar");
    expect(mockExportSessions).not.toHaveBeenCalled();
  });
});

describe("HeaderSection Qualifying Totals", () => {
  it("opens the screen without parameters it would ignore", async () => {
    jest.clearAllMocks();
    mockSignedIn = true;
    mockSubscribed = true;
    const meet = meetIn("Selected Open", "EDT", "America/New_York");
    mockSelection = { meetDetails: meet, availableMeets: [meet] };
    pressText(await render("Selected Open"), "Qualifying Totals");
    expect(mockPush).toHaveBeenCalledWith("/comp-data/new-qualifying-totals");
  });
});
