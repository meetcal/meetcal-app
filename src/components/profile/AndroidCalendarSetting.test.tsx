import React from "react";
import { Alert } from "react-native";
import { act, type ReactTestRenderer } from "react-test-renderer";

import { CalendarDestinationPickerModal } from "@/components/calendar/CalendarDestinationPickerModal";
import { AndroidCalendarSetting } from "@/components/profile/AndroidCalendarSetting";
import { ListRow } from "@/components/ui/ListRow";
import { showToast } from "@/lib/toast";
import { deferred, flushEffects } from "@/test-support/async";
import {
  mockCalendarAccess,
  mockPreferredCalendar,
  mockPreferredCalendarCleared,
  mockPreferredCalendarSaved,
  mockWritableCalendars,
} from "@/test-support/mocked-calendar";
import { renderTree } from "@/test-support/render";
import type { CalendarDestination } from "@/utils/calendar";

jest.mock("@/lib/toast", () => ({ showToast: jest.fn() }));
jest.mock("@/components/calendar/CalendarDestinationPickerModal", () => ({ CalendarDestinationPickerModal: () => null }));
jest.mock("@/utils/calendar", () => jest.requireActual<typeof import("@/test-support/mocked-calendar")>("@/test-support/mocked-calendar").mockedCalendar());

const HOME: CalendarDestination = { id: "1", label: "Home", title: "Home" };
const WORK: CalendarDestination = { id: "2", label: "Work", title: "Work" };

const row = (tree: ReactTestRenderer) => tree.root.findByType(ListRow).props;
const picker = (tree: ReactTestRenderer) => tree.root.findByType(CalendarDestinationPickerModal).props;

async function mount() {
  const tree = renderTree(<AndroidCalendarSetting />);
  await flushEffects();
  return tree;
}

async function openPicker(tree: ReactTestRenderer) {
  act(() => void row(tree).onPress?.());
  await flushEffects();
}

describe("AndroidCalendarSetting", () => {
  let error: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    mockPreferredCalendar.mockResolvedValue(HOME);
    mockWritableCalendars.mockResolvedValue([HOME, WORK]);
    jest.spyOn(Alert, "alert").mockImplementation(() => {});
    error = jest.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => jest.restoreAllMocks());

  it("shows the stored calendar once it is read", async () => {
    const read = deferred<CalendarDestination | null>();
    mockPreferredCalendar.mockReturnValue(read.promise);
    const tree = await mount();
    expect(row(tree)).toMatchObject({ value: "Loading...", disabled: true });

    read.resolve(HOME);
    await flushEffects();
    expect(row(tree)).toMatchObject({ value: "Home", disabled: false });
  });

  it("shows no calendar, and can still be opened, when the stored one cannot be read", async () => {
    mockPreferredCalendar.mockRejectedValue(new Error("storage busy"));
    const tree = await mount();
    expect(row(tree)).toMatchObject({ value: "Not set", disabled: false });
    expect(error).toHaveBeenCalledWith("Profile: failed to load preferred Android calendar", new Error("storage busy"));
  });

  it("saves the calendar picked from the list and shows it", async () => {
    const tree = await mount();
    await openPicker(tree);
    expect(picker(tree)).toMatchObject({ visible: true, destinations: [HOME, WORK], selectedId: "1" });

    act(() => void picker(tree).onSelect(WORK));
    await flushEffects();
    expect(mockPreferredCalendarSaved).toHaveBeenCalledWith("2");
    expect(row(tree).value).toBe("Work");
    expect(picker(tree).visible).toBe(false);
  });

  it("keeps the earlier calendar and the list open when the pick cannot be saved", async () => {
    mockPreferredCalendarSaved.mockRejectedValueOnce(new Error("disk full"));
    const tree = await mount();
    await openPicker(tree);
    act(() => void picker(tree).onSelect(WORK));
    await flushEffects();
    expect(row(tree).value).toBe("Home");
    expect(picker(tree).visible).toBe(true);
    expect(showToast).toHaveBeenCalledWith({ type: "error", message: "Could not save the selected calendar. Please try again." });
  });

  it("clears the stored calendar", async () => {
    const tree = await mount();
    await openPicker(tree);
    act(() => void picker(tree).onClear?.());
    await flushEffects();
    expect(mockPreferredCalendarCleared).toHaveBeenCalledTimes(1);
    expect(row(tree).value).toBe("Not set");
    expect(picker(tree).onClear).toBeUndefined();
  });

  it("keeps the calendar when it cannot be cleared", async () => {
    mockPreferredCalendarCleared.mockRejectedValueOnce(new Error("disk full"));
    const tree = await mount();
    await openPicker(tree);
    act(() => void picker(tree).onClear?.());
    await flushEffects();
    expect(row(tree).value).toBe("Home");
    expect(showToast).toHaveBeenCalledWith({ type: "error", message: "Could not clear the selected calendar. Please try again." });
  });

  it.each([
    ["calendar access is refused", () => mockCalendarAccess.mockResolvedValueOnce(false), "Permission Required"],
    ["the phone has no calendar to write to", () => mockWritableCalendars.mockResolvedValueOnce([]), "No Calendars Found"],
  ])("explains why there is no list when %s", async (_when, arrange, title) => {
    arrange();
    const tree = await mount();
    await openPicker(tree);
    expect(Alert.alert).toHaveBeenCalledWith(title, expect.any(String));
    expect(picker(tree).visible).toBe(false);
    expect(row(tree).disabled).toBe(false);
  });

  it("can be tried again after the phone's calendars could not be read", async () => {
    mockWritableCalendars.mockRejectedValueOnce(new Error("provider busy"));
    const tree = await mount();
    await openPicker(tree);
    expect(showToast).toHaveBeenCalledWith({ type: "error", message: "Could not load your device calendars. Please try again." });
    await openPicker(tree);
    expect(picker(tree).visible).toBe(true);
  });
});
