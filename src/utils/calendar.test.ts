import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Calendar from "expo-calendar/legacy";
import { Platform } from "react-native";
import { clearMeetConfigCache } from "@/data/meets/config";
import { fetchMeetByName } from "@/lib/database/meets-fetch";
import { createSessionDetailsDeepLink } from "@/utils/deepLinks";
import {
  calendarEventKey,
  type CalendarSession,
  clearUnpersistedCalendarEventIds,
  createCalendarEvents,
  createCalendarEventsToCalendar,
  describeCalendarWrite,
  getWritableCalendars,
  refreshCalendarEvents,
  resolvePreferredAndroidCalendar,
  setPreferredAndroidCalendarId,
} from "@/utils/calendar";
import { itemAt } from "@/test-support/checked-access";
import type { Schedule } from "@/types/schedule";

jest.mock("expo-calendar/legacy", () => ({
  EntityTypes: { EVENT: "event" },
  getCalendarPermissionsAsync: jest.fn(),
  requestCalendarPermissionsAsync: jest.fn(),
  getCalendarsAsync: jest.fn(async () => []),
  getDefaultCalendarAsync: jest.fn(),
  createEventAsync: jest.fn(async () => "event-1"),
  getEventAsync: jest.fn(async () => {
    throw Object.assign(new Error("not found"), { code: "ERR_EVENT_NOT_FOUND" });
  }),
  updateEventAsync: jest.fn(async () => undefined),
}));

jest.mock("@/lib/database/meets-fetch", () => ({ fetchMeetByName: jest.fn() }));

const mockFetchMeetByName = fetchMeetByName as jest.MockedFunction<typeof fetchMeetByName>;
const mockCreateEventAsync = Calendar.createEventAsync as jest.MockedFunction<
  typeof Calendar.createEventAsync
>;

function eventNotFound(code = "ERR_EVENT_NOT_FOUND"): Error {
  return Object.assign(new Error("Event could not be found"), { code });
}

const LOS_ANGELES_MEET = {
  id: "meet-1",
  name: "West Coast Open",
  venue: {
    name: "Arena",
    address: { street: "1 Main St", city: "Los Angeles", state: "CA", zip: "90001" },
  },
  time: {
    timeZone: "America/Los_Angeles",
    timeZoneIdentifier: "America/Los_Angeles",
    abbreviation: "PDT",
    utcOffset: 7,
  },
  dates: { start: "2026-06-20", end: "2026-06-21" },
  status: "upcoming" as const,
};

describe("calendar event input", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    clearMeetConfigCache();
    mockFetchMeetByName.mockResolvedValue(LOS_ANGELES_MEET);
    mockCreateEventAsync.mockResolvedValue("event-1");
  });

  async function buildEvent(overrides: Partial<CalendarSession> = {}) {
    await createCalendarEventsToCalendar(
      [
        {
          meet: "West Coast Open",
          date: "2026-06-20",
          startTime: "10:00 AM",
          weighInTime: "8:00 AM",
          sessionNumber: "3",
          platform: "Red",
          weightClass: "71kg",
          ...overrides,
        },
      ],
      "cal-1",
    );
    expect(mockCreateEventAsync).toHaveBeenCalledTimes(1);
    const [calendarId, input] = itemAt(mockCreateEventAsync.mock.calls, 0);
    expect(calendarId).toBe("cal-1");
    return input as {
      url: string;
      startDate: Date;
      endDate: Date;
      timeZone: string;
      notes: string;
      location: string;
    };
  }

  it("links the event to the real session-details route", async () => {
    const input = await buildEvent();

    expect(input.url).toBe(
      createSessionDetailsDeepLink({
        meet: "West Coast Open",
        sessionNumber: "3",
        platform: "Red",
      }),
    );
  });

  it("exports a meet outside the US in its own zone", async () => {
    mockFetchMeetByName.mockResolvedValue({
      ...LOS_ANGELES_MEET,
      time: {
        timeZone: "Asia/Tokyo",
        timeZoneIdentifier: "Asia/Tokyo",
        abbreviation: "GMT+9",
        utcOffset: -9,
      },
    });
    const input = await buildEvent();

    expect(input.startDate.toISOString()).toBe("2026-06-20T01:00:00.000Z");
    expect(input.timeZone).toBe("Asia/Tokyo");
    expect(input.notes).toContain("Weigh-in Time: 8:00 AM GMT+9");
  });

  it("writes no event for a meet whose zone is unknown, instead of placing it in New York", async () => {
    mockFetchMeetByName.mockResolvedValue({
      ...LOS_ANGELES_MEET,
      time: {
        timeZone: "",
        timeZoneIdentifier: "America/New_York",
        abbreviation: "EDT",
        utcOffset: 4,
      },
      timeZoneUnknown: true,
    } as never);
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(
        createCalendarEventsToCalendar(
          [
            {
              meet: "West Coast Open",
              date: "2026-06-20",
              startTime: "10:00 AM",
              weighInTime: "8:00 AM",
              sessionNumber: "3",
              platform: "Red",
              weightClass: "71kg",
            },
          ],
          "cal-1",
        ),
      ).rejects.toThrow("time zone isn't known");
      expect(mockCreateEventAsync).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("converts the meet-local wall clock in the meet's zone, not the device's", async () => {
    const input = await buildEvent();

    expect(input.startDate.toISOString()).toBe("2026-06-20T17:00:00.000Z");
    expect(input.endDate.getTime() - input.startDate.getTime()).toBe(2 * 60 * 60 * 1000);
    expect(input.timeZone).toBe("America/Los_Angeles");
    expect(input.notes).toContain("Weigh-in Time: 8:00 AM PDT");
    expect(input.location).toBe("Arena, 1 Main St, Los Angeles, CA 90001");
  });

  it("gives a meet with no real address no location", async () => {
    mockFetchMeetByName.mockResolvedValue({
      ...LOS_ANGELES_MEET,
      venue: {
        name: "West Coast Open",
        address: { street: "", city: "Unknown", state: "Unknown", zip: "Unknown" },
      },
    });
    const input = await buildEvent();
    expect(input.location).toBe("");
  });

  it("leaves an unknown weigh-in out of the notes", async () => {
    const input = await buildEvent({ weighInTime: "" });
    expect(input.notes).toBe("Weight Class: 71kg");
  });

  it("labels the weigh-in with the zone in force on the session's date", async () => {
    mockFetchMeetByName.mockResolvedValue({
      ...LOS_ANGELES_MEET,
      dates: { start: "2026-10-31", end: "2026-11-02" },
    });
    const input = await buildEvent({ date: "2026-11-02" });
    expect(input.notes).toContain("Weigh-in Time: 8:00 AM PST");
  });
});

type SdkCalendar = Awaited<ReturnType<typeof Calendar.getCalendarsAsync>>[number];
const mockGetCalendarsAsync = Calendar.getCalendarsAsync as jest.MockedFunction<
  typeof Calendar.getCalendarsAsync
>;
const mockGetDefaultCalendarAsync = Calendar.getDefaultCalendarAsync as jest.MockedFunction<
  typeof Calendar.getDefaultCalendarAsync
>;

const PREFERRED_KEY = "@preferred_android_calendar_id";

function sdkCalendar(overrides: Partial<SdkCalendar> & { id: string }): SdkCalendar {
  return {
    title: overrides.id,
    allowsModifications: true,
    isPrimary: false,
    ownerAccount: null,
    source: { name: "Local", isLocalAccount: false },
    ...overrides,
  } as SdkCalendar;
}

function onPlatform(os: "ios" | "android") {
  jest.replaceProperty(Platform, "OS", os);
  jest
    .spyOn(Platform, "select")
    .mockImplementation(((spec: Record<string, unknown>) =>
      os in spec ? spec[os] : spec.default) as typeof Platform.select);
}

const SESSION: CalendarSession = {
  meet: "West Coast Open",
  date: "2026-06-20",
  startTime: "10:00 AM",
  weighInTime: "8:00 AM",
  sessionNumber: "3",
  platform: "Red",
  weightClass: "71kg",
};

describe("calendar destinations and failures", () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    clearMeetConfigCache();
    mockFetchMeetByName.mockResolvedValue(LOS_ANGELES_MEET);
    mockCreateEventAsync.mockResolvedValue("event-1");
    await AsyncStorage.clear();
    jest.spyOn(console, "error").mockImplementation(() => {});
    jest.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe("getWritableCalendars on Android", () => {
    beforeEach(() => onPlatform("android"));

    it("drops read-only calendars and ids past Android's INT_MAX, then orders them", async () => {
      mockGetCalendarsAsync.mockResolvedValue([
        sdkCalendar({ id: "1", title: "Zeta", ownerAccount: "me@example.com" }),
        sdkCalendar({ id: "2", title: "Holidays", allowsModifications: false }),
        sdkCalendar({ id: "2147483648", title: "Overflow", isPrimary: true }),
        sdkCalendar({ id: "2147483647", title: "Alpha", ownerAccount: "me@example.com" }),
        sdkCalendar({ id: "3", title: "Device", source: { name: "Phone", isLocalAccount: true, type: "local" } }),
        sdkCalendar({ id: "4", title: "Work", isPrimary: true, ownerAccount: "work@example.com" }),
        sdkCalendar({ id: "5", title: "No Owner" }),
        sdkCalendar({ id: "acct-x", title: "Beta", ownerAccount: "me@example.com" }),
      ]);

      const calendars = await getWritableCalendars();

      expect(calendars.map((c) => c.id)).toEqual([
        "4",
        "2147483647",
        "acct-x",
        "1",
        "5",
        "3",
      ]);
      expect(calendars[0]).toEqual({
        id: "4",
        label: "Work - work@example.com - Primary",
        title: "Work",
        ownerAccount: "work@example.com",
        isPrimary: true,
        sourceName: "Local",
      });
      expect(calendars.find((c) => c.id === "3")?.label).toBe("Device - Phone");
    });
  });

  it("getWritableCalendars on iOS keeps every writable calendar in SDK order", async () => {
    onPlatform("ios");
    mockGetCalendarsAsync.mockResolvedValue([
      sdkCalendar({ id: "B", title: "Home" }),
      sdkCalendar({ id: "A", title: "Birthdays", allowsModifications: false }),
      sdkCalendar({ id: "9999999999", title: "Big id" }),
    ]);
    await expect(getWritableCalendars()).resolves.toMatchObject([{ id: "B" }, { id: "9999999999" }]);
  });

  describe("resolvePreferredAndroidCalendar", () => {
    beforeEach(() => onPlatform("android"));

    it("returns the stored calendar while it still exists", async () => {
      mockGetCalendarsAsync.mockResolvedValue([sdkCalendar({ id: "7", title: "Mine" })]);
      await setPreferredAndroidCalendarId("7");
      await expect(resolvePreferredAndroidCalendar()).resolves.toMatchObject({ id: "7" });
      await expect(AsyncStorage.getItem(PREFERRED_KEY)).resolves.toBe("7");
    });

    it.each([
      ["was removed from the device", "8", [sdkCalendar({ id: "7" })]],
      ["became read-only", "7", [sdkCalendar({ id: "7", allowsModifications: false })]],
    ])("clears the preference when the calendar %s", async (_label, stored, calendars) => {
      mockGetCalendarsAsync.mockResolvedValue(calendars);
      await setPreferredAndroidCalendarId(stored);
      await expect(resolvePreferredAndroidCalendar()).resolves.toBeNull();
      await expect(AsyncStorage.getItem(PREFERRED_KEY)).resolves.toBeNull();
    });
  });

  describe("createCalendarEvents on Android", () => {
    beforeEach(() => onPlatform("android"));

    it("asks for a default calendar when none is chosen, writing nothing", async () => {
      mockGetCalendarsAsync.mockResolvedValue([sdkCalendar({ id: "7" })]);
      await expect(createCalendarEvents([SESSION])).rejects.toThrow(
        "Choose a default calendar on this device before adding sessions.",
      );
      expect(mockCreateEventAsync).not.toHaveBeenCalled();
    });

    it("writes to the stored calendar", async () => {
      mockGetCalendarsAsync.mockResolvedValue([sdkCalendar({ id: "7" })]);
      await setPreferredAndroidCalendarId("7");
      await expect(createCalendarEvents([SESSION])).resolves.toEqual({
        total: 1,
        created: 1,
        updated: 0,
        failed: 0,
      });
      expect(itemAt(mockCreateEventAsync.mock.calls, 0)[0]).toBe("7");
    });

    it("shows the platform copy, not the SDK's text, when the SDK rejects", async () => {
      mockCreateEventAsync.mockRejectedValue(new Error("Cannot find calendar with id 17"));
      const failure = (await createCalendarEvents([SESSION], "17").catch((e: unknown) => e)) as Error;
      expect(failure.message).toBe(
        "Could not add events to calendar. Please make sure you have a calendar account configured and try again.",
      );
      expect(failure.message).not.toContain("id 17");
    });
  });

  describe("repeat exports and partial failures", () => {
    const mockGetEventAsync = Calendar.getEventAsync as jest.MockedFunction<
      typeof Calendar.getEventAsync
    >;
    const mockUpdateEventAsync = Calendar.updateEventAsync as jest.MockedFunction<
      typeof Calendar.updateEventAsync
    >;
    const SESSION_2: CalendarSession = { ...SESSION, sessionNumber: "4" };

    beforeEach(() => {
      clearUnpersistedCalendarEventIds();
      mockCreateEventAsync.mockReset();
      mockCreateEventAsync.mockResolvedValue("event-1");
      mockGetEventAsync.mockReset();
      mockGetEventAsync.mockRejectedValue(eventNotFound());
      mockUpdateEventAsync.mockReset();
      mockUpdateEventAsync.mockResolvedValue(undefined as never);
    });

    it("updates the event it created before instead of adding a second copy", async () => {
      await createCalendarEventsToCalendar([SESSION], "cal-1");
      mockGetEventAsync.mockResolvedValue({ id: "event-1" } as never);
      mockCreateEventAsync.mockResolvedValue("event-2");

      const result = await createCalendarEventsToCalendar([SESSION, SESSION_2], "cal-1");

      expect(result).toEqual({ total: 2, created: 1, updated: 1, failed: 0 });
      expect(mockUpdateEventAsync).toHaveBeenCalledWith("event-1", expect.any(Object));
      expect(mockCreateEventAsync).toHaveBeenCalledTimes(2);
    });

    it("creates the event again when the user deleted it from the calendar", async () => {
      await createCalendarEventsToCalendar([SESSION], "cal-1");
      const result = await createCalendarEventsToCalendar([SESSION], "cal-1");

      expect(result).toEqual({ total: 1, created: 1, updated: 0, failed: 0 });
      expect(mockUpdateEventAsync).not.toHaveBeenCalled();
    });

    it("reads Android's own code for a deleted event too", async () => {
      await createCalendarEventsToCalendar([SESSION], "cal-1");
      mockGetEventAsync.mockRejectedValue(eventNotFound("E_EVENT_NOT_FOUND"));

      await expect(createCalendarEventsToCalendar([SESSION], "cal-1")).resolves.toMatchObject({ created: 1 });
    });

    it("adds no second copy when the calendar cannot say whether the event is still there", async () => {
      await createCalendarEventsToCalendar([SESSION], "cal-1");
      mockGetEventAsync.mockRejectedValue(new Error("calendar provider is busy"));

      await expect(createCalendarEventsToCalendar([SESSION], "cal-1")).rejects.toThrow("Please try again");
      expect(mockCreateEventAsync).toHaveBeenCalledTimes(1);

      mockGetEventAsync.mockResolvedValue({ id: "event-1" } as never);
      await expect(createCalendarEventsToCalendar([SESSION], "cal-1")).resolves.toMatchObject({ updated: 1 });
    });

    it("adds nothing and keeps every stored event id when they cannot be read", async () => {
      mockCreateEventAsync.mockResolvedValueOnce("event-1").mockResolvedValueOnce("event-2");
      await createCalendarEventsToCalendar([SESSION, SESSION_2], "cal-1");
      mockGetEventAsync.mockImplementation(async (id) => ({ id }) as never);
      jest.spyOn(AsyncStorage, "getItem").mockRejectedValueOnce(new Error("storage busy"));

      await expect(createCalendarEventsToCalendar([SESSION], "cal-1")).rejects.toThrow("storage busy");
      expect(mockCreateEventAsync).toHaveBeenCalledTimes(2);

      await expect(createCalendarEventsToCalendar([SESSION, SESSION_2], "cal-1")).resolves.toEqual({
        total: 2,
        created: 0,
        updated: 2,
        failed: 0,
      });
    });

    it("still exports when the stored event ids are damaged beyond reading", async () => {
      await AsyncStorage.setItem("@calendar_event_ids_v1", "{not json");

      await expect(createCalendarEventsToCalendar([SESSION], "cal-1")).resolves.toMatchObject({ created: 1 });
      await expect(AsyncStorage.getItem("@calendar_event_ids_v1")).resolves.toContain("event-1");
    });

    it("keeps writing after a failed session and reports it instead of throwing", async () => {
      mockCreateEventAsync
        .mockRejectedValueOnce(new Error("denied"))
        .mockResolvedValueOnce("event-2");

      const result = await createCalendarEventsToCalendar([SESSION, SESSION_2], "cal-1");

      expect(result).toEqual({ total: 2, created: 1, updated: 0, failed: 1 });
      mockGetEventAsync.mockImplementation(async (id) => {
        if (id === "event-2") return { id } as never;
        throw eventNotFound();
      });
      mockCreateEventAsync.mockResolvedValue("event-3");
      await expect(
        createCalendarEventsToCalendar([SESSION, SESSION_2], "cal-1"),
      ).resolves.toEqual({ total: 2, created: 1, updated: 1, failed: 0 });
    });

    it("keeps the earlier event and adds no second one when updating it fails for now", async () => {
      await createCalendarEventsToCalendar([SESSION], "cal-1");
      mockCreateEventAsync.mockClear();
      mockGetEventAsync.mockResolvedValue({ id: "event-1", calendarId: "cal-1" } as never);
      jest
        .mocked(Calendar.getCalendarsAsync)
        .mockResolvedValueOnce([{ id: "cal-1", allowsModifications: true }] as never);
      mockUpdateEventAsync.mockRejectedValueOnce(new Error("calendar store busy"));

      await expect(createCalendarEventsToCalendar([SESSION], "cal-1")).rejects.toThrow();
      expect(mockCreateEventAsync).not.toHaveBeenCalled();

      await expect(createCalendarEventsToCalendar([SESSION], "cal-1")).resolves.toEqual({
        total: 1,
        created: 0,
        updated: 1,
        failed: 0,
      });
      expect(mockUpdateEventAsync).toHaveBeenLastCalledWith("event-1", expect.any(Object));
    });

    it("adds the event again when it is deleted between the lookup and the update", async () => {
      await createCalendarEventsToCalendar([SESSION], "cal-1");
      mockGetEventAsync.mockResolvedValue({ id: "event-1", calendarId: "cal-1" } as never);
      mockUpdateEventAsync.mockRejectedValueOnce(eventNotFound());
      mockCreateEventAsync.mockResolvedValue("event-2");

      await expect(createCalendarEventsToCalendar([SESSION], "cal-1")).resolves.toEqual({
        total: 1,
        created: 1,
        updated: 0,
        failed: 0,
      });
    });

    it("adds the event again when the earlier one can no longer be updated", async () => {
      await createCalendarEventsToCalendar([SESSION], "cal-1");
      mockGetEventAsync.mockResolvedValue({ id: "event-1", calendarId: "cal-1" } as never);
      jest
        .mocked(Calendar.getCalendarsAsync)
        .mockResolvedValueOnce([{ id: "cal-1", allowsModifications: false }] as never);
      mockUpdateEventAsync.mockRejectedValue(new Error("read-only calendar"));
      mockCreateEventAsync.mockResolvedValue("event-2");

      await expect(createCalendarEventsToCalendar([SESSION], "cal-1")).resolves.toEqual({
        total: 1,
        created: 1,
        updated: 0,
        failed: 0,
      });
      mockGetEventAsync.mockImplementation(async (id) => ({ id }) as never);
      mockUpdateEventAsync.mockResolvedValue(undefined as never);
      await createCalendarEventsToCalendar([SESSION], "cal-1");
      expect(mockUpdateEventAsync).toHaveBeenLastCalledWith("event-2", expect.any(Object));
    });

    it("does not create the same event twice when two exports overlap", async () => {
      mockCreateEventAsync.mockResolvedValueOnce("event-1").mockResolvedValueOnce("event-2");
      mockGetEventAsync.mockImplementation(async (id) => ({ id }) as never);

      const [first, second] = await Promise.all([
        createCalendarEventsToCalendar([SESSION], "cal-1"),
        createCalendarEventsToCalendar([SESSION], "cal-1"),
      ]);

      expect(mockCreateEventAsync).toHaveBeenCalledTimes(1);
      expect(first.created + second.created).toBe(1);
      expect(second.updated).toBe(1);
    });

    it("adds the session to a newly chosen Android calendar instead of updating the old one", async () => {
      onPlatform("android");
      mockGetEventAsync.mockImplementation(async (id) => ({ id }) as never);
      mockCreateEventAsync.mockResolvedValueOnce("work-event").mockResolvedValueOnce("home-event");

      await createCalendarEventsToCalendar([SESSION], "work");
      const home = await createCalendarEventsToCalendar([SESSION], "home");

      expect(home).toEqual({ total: 1, created: 1, updated: 0, failed: 0 });
      expect(mockCreateEventAsync).toHaveBeenLastCalledWith("home", expect.any(Object));
      expect(mockUpdateEventAsync).not.toHaveBeenCalled();

      const work = await createCalendarEventsToCalendar([SESSION], "work");
      expect(work).toEqual({ total: 1, created: 0, updated: 1, failed: 0 });
      expect(mockUpdateEventAsync).toHaveBeenCalledWith("work-event", expect.any(Object));
    });

    it("still updates an event whose id could not be stored, for the rest of the session", async () => {
      mockGetEventAsync.mockImplementation(async (id) => ({ id }) as never);
      const setItem = jest
        .spyOn(AsyncStorage, "setItem")
        .mockRejectedValueOnce(new Error("storage full"));

      await createCalendarEventsToCalendar([SESSION], "cal-1");
      expect(setItem).toHaveBeenCalled();
      const again = await createCalendarEventsToCalendar([SESSION], "cal-1");

      expect(again).toEqual({ total: 1, created: 0, updated: 1, failed: 0 });
      expect(mockCreateEventAsync).toHaveBeenCalledTimes(1);
      expect(mockUpdateEventAsync).toHaveBeenCalledWith("event-1", expect.any(Object));
    });

    it("updates the earlier event on iOS after the default calendar changes, instead of adding a copy", async () => {
      onPlatform("ios");
      mockGetEventAsync.mockImplementation(async (id) => ({ id }) as never);
      mockCreateEventAsync.mockResolvedValueOnce("work-event");

      await createCalendarEventsToCalendar([SESSION], "work");
      const home = await createCalendarEventsToCalendar([SESSION], "home");

      expect(home).toEqual({ total: 1, created: 0, updated: 1, failed: 0 });
      expect(mockCreateEventAsync).toHaveBeenCalledTimes(1);
      expect(mockUpdateEventAsync).toHaveBeenCalledWith("work-event", expect.any(Object));
    });

    it("keys events by calendar, meet, session and canonical platform", () => {
      expect(calendarEventKey({ meet: "M", sessionNumber: "3", platform: "red" }, "c")).toBe(
        calendarEventKey({ meet: "M", sessionNumber: "3", platform: "Red" }, "c"),
      );
      expect(calendarEventKey({ meet: "M", sessionNumber: "3", platform: "Red" }, "c")).not.toBe(
        calendarEventKey({ meet: "N", sessionNumber: "3", platform: "Red" }, "c"),
      );
    });
  });

  describe("refreshCalendarEvents", () => {
    const mockGetEventAsync = Calendar.getEventAsync as jest.MockedFunction<
      typeof Calendar.getEventAsync
    >;
    const mockUpdateEventAsync = Calendar.updateEventAsync as jest.MockedFunction<
      typeof Calendar.updateEventAsync
    >;
    const mockGetPermissions = Calendar.getCalendarPermissionsAsync as jest.MockedFunction<
      typeof Calendar.getCalendarPermissionsAsync
    >;
    const MEET = SESSION.meet;

    function scheduleAt(startTime: string, weighInTime = "", otherStart = "2:00 PM"): Schedule {
      return [
        {
          date: "Saturday, June 20",
          fullDate: "2026-06-20",
          sessions: [
            {
              id: "s-3",
              number: 3,
              startTime,
              weighInTime,
              platforms: [{ platform: "Red", weightClass: "71kg" }],
            },
            {
              id: "s-7",
              number: 7,
              startTime: otherStart,
              weighInTime: "",
              platforms: [{ platform: "Red", weightClass: "81kg" }],
            },
          ],
        },
      ] as unknown as Schedule;
    }

    const BEFORE = scheduleAt("10:00 AM", "8:00 AM");

    async function addedEvent(): Promise<{ startDate: Date; endDate: Date; notes: string }> {
      await createCalendarEventsToCalendar([SESSION], "cal-1");
      const [, input] = itemAt(mockCreateEventAsync.mock.calls, 0);
      return input as { startDate: Date; endDate: Date; notes: string };
    }

    function lastUpdate(): Partial<Calendar.Event> & { startDate: Date; endDate: Date; notes: string } {
      const [, input] = itemAt(mockUpdateEventAsync.mock.calls, 0);
      return input as Partial<Calendar.Event> & { startDate: Date; endDate: Date; notes: string };
    }

    async function moveStoredEvent(stored: Partial<Calendar.Event>) {
      const { startDate, endDate, notes } = await addedEvent();
      mockGetEventAsync.mockResolvedValue({ id: "event-1", startDate, endDate, notes, ...stored } as never);
      await refreshCalendarEvents(MEET, BEFORE, scheduleAt("11:00 AM", "9:00 AM"));
      const { startDate: _start, endDate: _end, notes: _notes, ...kept } = lastUpdate();
      return kept;
    }

    beforeEach(() => {
      clearUnpersistedCalendarEventIds();
      mockGetEventAsync.mockReset();
      mockUpdateEventAsync.mockReset();
      mockUpdateEventAsync.mockResolvedValue(undefined as never);
      mockGetPermissions.mockResolvedValue({ status: "granted" } as never);
    });

    it("moves an event MeetCal added when the meet moves its session", async () => {
      const added = await addedEvent();
      mockGetEventAsync.mockResolvedValue({ id: "event-1", ...added } as never);

      await expect(
        refreshCalendarEvents(MEET, BEFORE, scheduleAt("1:00 PM", "11:00 AM")),
      ).resolves.toBe(1);

      const update = lastUpdate();
      expect(itemAt(mockUpdateEventAsync.mock.calls, 0)[0]).toBe("event-1");
      expect(update.startDate.toISOString()).toBe("2026-06-20T20:00:00.000Z");
      expect(update.endDate.toISOString()).toBe("2026-06-20T22:00:00.000Z");
      expect(update.notes).toBe("Weight Class: 71kg\nWeigh-in Time: 11:00 AM PDT");
    });

    it("shifts an event the user moved by the same amount, keeping their notes", async () => {
      const added = await addedEvent();
      const warmUp = new Date(added.startDate.getTime() - 30 * 60 * 1000);
      mockGetEventAsync.mockResolvedValue({
        id: "event-1",
        startDate: warmUp.toISOString(),
        endDate: added.endDate.toISOString(),
        notes: "Weight Class: F 48, F 53\nWeigh-in Time: 8:00 AM PDT\nBring chalk",
      } as never);

      await refreshCalendarEvents(MEET, BEFORE, scheduleAt("11:00 AM", "9:00 AM"));

      const update = lastUpdate();
      expect(update.startDate.getTime() - warmUp.getTime()).toBe(60 * 60 * 1000);
      expect(update.notes).toBe("Weight Class: F 48, F 53\nBring chalk\nWeigh-in Time: 9:00 AM PDT");
    });

    describe("on Android, whose update deletes the reminders and writes the phone's zone", () => {
      beforeEach(() => onPlatform("android"));

      it("sends back the event's own reminders and zones", async () => {
        const alarms = [
          { relativeOffset: -60, method: "default" },
          { relativeOffset: -1440, method: "email" },
        ] as Calendar.Alarm[];
        await expect(
          moveStoredEvent({ alarms, timeZone: "America/Los_Angeles", endTimeZone: "America/Denver" }),
        ).resolves.toEqual({ alarms, timeZone: "America/Los_Angeles", endTimeZone: "America/Denver" });
      });

      it("adds no reminder to an event the user left without one", async () => {
        await expect(
          moveStoredEvent({ alarms: [], timeZone: "America/Los_Angeles", endTimeZone: "America/Denver" }),
        ).resolves.toEqual({ timeZone: "America/Los_Angeles", endTimeZone: "America/Denver" });
      });
    });

    describe("on iOS, whose update blanks the fields it is not given", () => {
      beforeEach(() => onPlatform("ios"));

      const stored = {
        title: "Session 3 - Platform Red",
        location: "Arena",
        allDay: false,
        availability: "busy",
      } as Partial<Calendar.Event>;

      it("sends back the event's title, place, availability and reminders, and not its zone's display name", async () => {
        const alarms = [{ relativeOffset: -60 }, { relativeOffset: 0, absoluteDate: "2026-06-19T17:00:00.000Z" }];
        await expect(moveStoredEvent({ ...stored, alarms, timeZone: "PDT" })).resolves.toEqual({ ...stored, alarms });
      });

      it("adds no reminder to an event the user left without one", async () => {
        const { alarms } = await moveStoredEvent(stored);
        expect(alarms ?? []).toEqual([]);
      });
    });

    it("leaves an event alone when only another session moves", async () => {
      await addedEvent();

      await expect(
        refreshCalendarEvents(MEET, BEFORE, scheduleAt("10:00 AM", "8:00 AM", "4:00 PM")),
      ).resolves.toBe(0);
      expect(mockGetEventAsync).not.toHaveBeenCalled();
      expect(mockUpdateEventAsync).not.toHaveBeenCalled();
    });

    it("moves the event's weigh-in when only the weigh-in changes", async () => {
      const added = await addedEvent();
      mockGetEventAsync.mockResolvedValue({ id: "event-1", ...added } as never);

      await expect(refreshCalendarEvents(MEET, BEFORE, scheduleAt("10:00 AM", "7:30 AM"))).resolves.toBe(1);
      expect(lastUpdate().startDate.getTime()).toBe(added.startDate.getTime());
      expect(lastUpdate().notes).toContain("Weigh-in Time: 7:30 AM PDT");
    });

    it("never asks for calendar access and writes nothing without it", async () => {
      await addedEvent();
      mockGetPermissions.mockResolvedValue({ status: "denied" } as never);

      await expect(refreshCalendarEvents(MEET, BEFORE, scheduleAt("1:00 PM"))).resolves.toBe(0);
      expect(Calendar.requestCalendarPermissionsAsync).not.toHaveBeenCalled();
      expect(mockGetEventAsync).not.toHaveBeenCalled();
    });

    it("skips an event the user deleted, and a session the schedule no longer times", async () => {
      await addedEvent();
      mockGetEventAsync.mockRejectedValue(eventNotFound());
      await expect(refreshCalendarEvents(MEET, BEFORE, scheduleAt("1:00 PM"))).resolves.toBe(0);

      mockGetEventAsync.mockResolvedValue({ id: "event-1" } as never);
      await expect(refreshCalendarEvents(MEET, BEFORE, scheduleAt(""))).resolves.toBe(0);
      expect(mockUpdateEventAsync).not.toHaveBeenCalled();
    });

    it("reads nothing from the calendar for a meet with no events added", async () => {
      await expect(
        refreshCalendarEvents("Other Meet", BEFORE, scheduleAt("1:00 PM")),
      ).resolves.toBe(0);
      expect(mockGetPermissions).not.toHaveBeenCalled();
    });
  });

  describe("createCalendarEvents on iOS", () => {
    beforeEach(() => onPlatform("ios"));

    it("falls back to the first writable calendar, never a read-only one", async () => {
      mockGetDefaultCalendarAsync.mockRejectedValue(new Error("no default"));
      mockGetCalendarsAsync.mockResolvedValue([
        sdkCalendar({ id: "subscribed", allowsModifications: false }),
        sdkCalendar({ id: "home" }),
      ]);
      await createCalendarEvents([SESSION]);
      expect(itemAt(mockCreateEventAsync.mock.calls, 0)[0]).toBe("home");
    });

    it("says no calendar is set up when every calendar is read-only", async () => {
      mockGetDefaultCalendarAsync.mockResolvedValue(null as never);
      mockGetCalendarsAsync.mockResolvedValue([
        sdkCalendar({ id: "subscribed", allowsModifications: false }),
      ]);
      await expect(createCalendarEvents([SESSION])).rejects.toThrow("No suitable calendar found");
      expect(mockCreateEventAsync).not.toHaveBeenCalled();
    });

    it("keeps the time-zone explanation for a meet whose zone is unknown", async () => {
      mockGetDefaultCalendarAsync.mockResolvedValue(sdkCalendar({ id: "home" }) as never);
      mockFetchMeetByName.mockResolvedValue({
        ...LOS_ANGELES_MEET,
        time: { ...LOS_ANGELES_MEET.time, timeZone: "" },
        timeZoneUnknown: true,
      });
      const timeZoneMessage =
        "This meet's time zone isn't known yet, so its sessions can't be added to your calendar. Try again later.";
      await expect(createCalendarEvents([SESSION])).rejects.toThrow(timeZoneMessage);
      expect(mockCreateEventAsync).not.toHaveBeenCalled();
    });

    it("shows the iOS copy when the SDK rejects", async () => {
      mockGetDefaultCalendarAsync.mockResolvedValue(sdkCalendar({ id: "home" }) as never);
      mockCreateEventAsync.mockRejectedValue(new Error("EKErrorDomain error 1"));
      await expect(createCalendarEvents([SESSION])).rejects.toThrow(
        /^Could not add events to calendar\. Please try again\.$/,
      );
    });
  });
});

describe("describeCalendarWrite", () => {
  const result = (created: number, updated: number, failed: number) => ({
    total: created + updated + failed,
    created,
    updated,
    failed,
  });

  it("names the calendar when every session was added", () => {
    expect(describeCalendarWrite(result(2, 0, 0), { calendarTitle: "Work" })).toEqual({
      type: "success",
      message: "Added 2 sessions to Work.",
    });
  });

  it("says when the events were already there and only updated", () => {
    expect(describeCalendarWrite(result(0, 1, 0))).toEqual({
      type: "success",
      message: "1 session already in your calendar is up to date.",
    });
    expect(describeCalendarWrite(result(1, 2, 0)).message).toBe(
      "Added 1 session to your calendar and updated 2 already there.",
    );
  });

  it("reports N of M when sessions were skipped or failed", () => {
    expect(describeCalendarWrite(result(2, 0, 0), { skipped: 1 })).toEqual({
      type: "info",
      message: "Added 2 of 3 sessions to your calendar. 1 session had no schedule details.",
    });
    expect(describeCalendarWrite(result(1, 0, 2))).toEqual({
      type: "error",
      message:
        "Added 1 of 3 sessions to your calendar. 2 sessions could not be written; try again to add them.",
    });
  });
});
