import React from "react";
import { Alert, Platform } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import { showToast } from "@/lib/toast";
import {
  mockCalendarAccess,
  mockCalendarEventsWritten,
  mockDefaultIosCalendarWritten,
  mockPreferredCalendar,
  mockPreferredCalendarSaved,
  mockWritableCalendars,
} from "@/test-support/mocked-calendar";
import type { CalendarSession } from "@/utils/calendar";
import { useCalendarSessionsExport } from "./useCalendarSessionsExport";
import { itemAt } from "@/test-support/checked-access";

jest.mock("@/lib/toast", () => ({ showToast: jest.fn() }));
jest.mock("@/utils/calendar", () => jest.requireActual<typeof import("@/test-support/mocked-calendar")>("@/test-support/mocked-calendar").mockedCalendar());

const SESSION: CalendarSession = {
  date: "2026-06-20",
  startTime: "9:00 AM",
  weighInTime: "7:00 AM",
  sessionNumber: "1",
  platform: "Red",
  weightClass: "89",
  meet: "Nationals",
};

let hook!: ReturnType<typeof useCalendarSessionsExport>;
function Harness() {
  const value = useCalendarSessionsExport();
  React.useEffect(() => {
    hook = value;
  });
  return null;
}

async function settle() {
  await act(async () => {
    await new Promise<void>((resolve) => setImmediate(resolve));
  });
}

async function confirmExport(sessions: CalendarSession[], skipped?: number) {
  act(() => hook.exportSessions(sessions, { skipped }));
  const buttons = itemAt(jest.mocked(Alert.alert).mock.calls, 0)[2] ?? [];
  await act(async () => {
    buttons.find((b) => b.text === "Add")?.onPress?.();
  });
  await settle();
}

let tree!: ReactTestRenderer;
const originalOS = Platform.OS;
const onPlatform = (os: string) =>
  Object.defineProperty(Platform, "OS", { value: os, configurable: true });

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Alert, "alert").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
  act(() => {
    tree = create(<Harness />);
  });
});

afterEach(() => {
  act(() => tree.unmount());
  onPlatform(originalOS);
  jest.restoreAllMocks();
});

describe("useCalendarSessionsExport", () => {
  it("only shows a toast for an empty batch", () => {
    act(() => hook.exportSessions([]));
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ type: "info" }));
  });

  it("says why nothing was added when every session lacked schedule details", () => {
    act(() => hook.exportSessions([], { skipped: 2 }));
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
  });

  it("writes to the system calendar on iOS after confirmation", async () => {
    onPlatform("ios");
    await confirmExport([SESSION]);
    expect(itemAt(jest.mocked(Alert.alert).mock.calls, 0)[1]).toBe("Add 1 session to your calendar?");
    expect(mockDefaultIosCalendarWritten).toHaveBeenCalledWith([SESSION]);
    expect(showToast).toHaveBeenCalledWith({
      type: "success",
      message: "Added 1 session to your calendar.",
    });
  });

  it("reports N of M when the caller skipped sessions", async () => {
    onPlatform("ios");
    await confirmExport([SESSION], 1);
    expect(showToast).toHaveBeenCalledWith({
      type: "info",
      message: "Added 1 of 2 sessions to your calendar. 1 session had no schedule details.",
    });
  });

  it("stops at a denied permission", async () => {
    mockCalendarAccess.mockResolvedValueOnce(false);
    await confirmExport([SESSION]);
    expect(mockDefaultIosCalendarWritten).not.toHaveBeenCalled();
    expect(Alert.alert).toHaveBeenLastCalledWith(
      "Permission Required",
      expect.any(String),
    );
  });

  it("shows the mapped error when nothing could be written, never the SDK's own text", async () => {
    onPlatform("ios");
    mockDefaultIosCalendarWritten.mockRejectedValueOnce(new Error("EKErrorDomain error 1"));
    await confirmExport([SESSION]);
    expect(showToast).toHaveBeenCalledWith({
      type: "error",
      message: "Could not add events to calendar. Please try again.",
    });
  });

  it("on Android writes to the remembered calendar and names it", async () => {
    onPlatform("android");
    mockPreferredCalendar.mockResolvedValueOnce({ id: "cal-9", label: "Home", title: "Home" });
    await confirmExport([SESSION]);
    expect(mockCalendarEventsWritten).toHaveBeenCalledWith([SESSION], "cal-9");
    expect(showToast).toHaveBeenCalledWith({ type: "success", message: "Added 1 session to Home." });
  });

  it("on Android also reports the sessions the caller skipped", async () => {
    onPlatform("android");
    mockPreferredCalendar.mockResolvedValueOnce({ id: "cal-9", label: "Home", title: "Home" });
    await confirmExport([SESSION], 1);
    expect(showToast).toHaveBeenCalledWith({
      type: "info",
      message: "Added 1 of 2 sessions to Home. 1 session had no schedule details.",
    });
  });

  it("on Android without a remembered calendar, opens the picker and remembers the choice", async () => {
    onPlatform("android");
    const destination = { id: "cal-1", label: "Work", title: "Work" };
    mockPreferredCalendar.mockResolvedValueOnce(null);
    mockWritableCalendars.mockResolvedValueOnce([destination]);
    await confirmExport([SESSION]);
    expect(hook.picker.visible).toBe(true);
    expect(hook.picker.destinations).toEqual([destination]);

    act(() => hook.picker.onSelect(destination));
    await settle();
    expect(mockPreferredCalendarSaved).toHaveBeenCalledWith("cal-1");
    expect(mockCalendarEventsWritten).toHaveBeenCalledWith([SESSION], "cal-1");
    expect(hook.picker.visible).toBe(false);
  });

  it("reports the skipped sessions after the Android calendar is picked", async () => {
    onPlatform("android");
    const destination = { id: "cal-1", label: "Work", title: "Work" };
    mockWritableCalendars.mockResolvedValueOnce([destination]);
    await confirmExport([SESSION], 1);
    act(() => hook.picker.onSelect(destination));
    await settle();
    expect(showToast).toHaveBeenCalledWith({
      type: "info",
      message: "Added 1 of 2 sessions to Work. 1 session had no schedule details.",
    });
  });

  it("keeps the picker open and usable when the picked calendar could not be written", async () => {
    onPlatform("android");
    const destination = { id: "cal-1", label: "Work", title: "Work" };
    mockWritableCalendars.mockResolvedValueOnce([destination]);
    await confirmExport([SESSION]);
    mockCalendarEventsWritten.mockRejectedValueOnce(new Error("provider busy"));
    act(() => hook.picker.onSelect(destination));
    expect(hook.picker.isLoading).toBe(true);
    await settle();
    expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
    expect(hook.picker).toMatchObject({ visible: true, isLoading: false });
  });

  describe("a single session from session details", () => {
    it("writes it to the remembered Android calendar without asking, so it keeps its reminder and link", async () => {
      onPlatform("android");
      mockPreferredCalendar.mockResolvedValueOnce({ id: "cal-9", label: "Home", title: "Home" });
      act(() => hook.exportSessions([SESSION], { confirm: false }));
      await settle();
      expect(Alert.alert).not.toHaveBeenCalled();
      expect(mockCalendarEventsWritten).toHaveBeenCalledWith([SESSION], "cal-9");
    });

    it("asks which Android calendar to use the first time", async () => {
      onPlatform("android");
      const destination = { id: "cal-1", label: "Work", title: "Work" };
      mockWritableCalendars.mockResolvedValueOnce([destination]);
      act(() => hook.exportSessions([SESSION], { confirm: false }));
      await settle();
      expect(hook.picker.visible).toBe(true);
      expect(mockCalendarEventsWritten).not.toHaveBeenCalled();
    });

    it("writes (or updates) it in the default calendar on iOS", async () => {
      onPlatform("ios");
      act(() => hook.exportSessions([SESSION], { confirm: false }));
      await settle();
      expect(mockDefaultIosCalendarWritten).toHaveBeenCalledWith([SESSION]);
    });
  });
});
