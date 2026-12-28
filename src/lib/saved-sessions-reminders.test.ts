import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Effect from "effect/Effect";
import {
  createReminderSyncRunner,
  defaultReminderSyncDeps,
  REMINDER_CLOCK_SAMPLE_MAX_AGE_MS,
  reminderClockSkewMs,
  MAX_PENDING_REMINDERS,
  type DesiredReminder,
  NOTIFICATION_LEAD_MS,
  planReminderSync,
  reminderTriggerDate,
  type ReminderSyncDeps,
  desiredReminders,
  SESSION_REMINDER_KIND,
  sessionRemindersSynced,
  toScheduledReminders,
} from "@/lib/saved-sessions-reminders";
import type { SavedSession } from "@/lib/saved-sessions-store";
import type { Schedule } from "@/types/schedule";
import { attempting } from "@/lib/effects";
import { NOTIFICATION_ENABLED_KEY } from "@/utils/notifications";
import { mockCancelNotification, mockListScheduled, mockScheduleNotification } from "@/test-support/mocked-notifications";
import { promised, promising } from "@/test-support/promising";
import { itemAt } from "@/test-support/checked-access";
import { UNUSABLE_SESSION_STARTS } from "@/test-support/unusable-session-starts";
import { clearMeetConfigCache } from "@/data/meets/config";
import { mockFetchMeetByName } from "@/test-support/mocked-known-meet";
import { Platform } from "react-native";

jest.mock("@/utils/notifications", () => jest.requireActual<typeof import("@/test-support/mocked-notifications")>("@/test-support/mocked-notifications").mockedNotifications);

jest.mock("@/lib/exact-alarms", () => ({
  exactAlarmStatus: jest.requireActual<typeof import("effect/Effect")>("effect/Effect").succeed("not-needed"),
  exactAlarmsFromStatus: jest.fn(() => null),
}));

jest.mock("@/lib/database/meet-data-reads", () => jest.requireActual<typeof import("@/test-support/mocked-schedules")>("@/test-support/mocked-schedules").mockedScheduleReads);

jest.mock("@/lib/database/meets-fetch", () => jest.requireActual<typeof import("@/test-support/mocked-known-meet")>("@/test-support/mocked-known-meet").mockedKnownMeet);

const syncSessionReminders = promising(sessionRemindersSynced);
const resolveDesiredReminders = promising(desiredReminders);

const NOW = new Date("2099-06-20T08:00:00.000Z");

function saved(id: string, overrides: Partial<SavedSession> = {}): SavedSession {
  return {
    id,
    meet: "Test Meet" as never,
    sessionNumber: 1,
    platform: "Red",
    weightClass: "71kg",
    startTime: "11:00 AM",
    weighInTime: "9:00 AM",
    date: "2099-06-20",
    ...overrides,
  };
}

const MOVED_SCHEDULE = [
  {
    date: "June 20, 2099",
    fullDate: "2099-06-20",
    sessions: [
      {
        id: "s1",
        number: 1,
        startTime: "2:00 PM",
        weighInTime: "12:00 PM",
        platforms: [{ platform: "Red", weightClass: "71kg", platformStartTime: "2:00 PM" }],
      },
    ],
  },
] as unknown as Schedule;

function deps(overrides: Partial<ReminderSyncDeps> = {}): ReminderSyncDeps {
  return {
    now: () => NOW,
    timeZoneFor: jest.fn(() => Effect.succeed("UTC")),
    readSchedule: jest.fn(() => Effect.succeed([] as Schedule)),
    ...overrides,
  };
}

function reminder(id: string, triggerAtMs: number, fireAtMs = triggerAtMs): DesiredReminder {
  return { session: saved(id), triggerAtMs, fireAtMs };
}

beforeEach(async () => {
  await AsyncStorage.clear();
  clearMeetConfigCache();
  jest.clearAllMocks();
  mockListScheduled.mockResolvedValue([]);
});

describe("reminderTriggerDate", () => {
  it("fires one hour before the session starts", () => {
    const start = new Date("2099-06-20T15:00:00.000Z");
    expect(NOTIFICATION_LEAD_MS).toBe(60 * 60 * 1000);
    expect(reminderTriggerDate(start).toISOString()).toBe("2099-06-20T14:00:00.000Z");
  });
});

describe("toScheduledReminders", () => {
  it("reads tagged reminders and untagged ones from older builds, and nothing else", () => {
    expect(
      toScheduledReminders([
        { identifier: "a", data: { kind: SESSION_REMINDER_KIND, triggerAtMs: 5, identifier: "a" } },
        { identifier: "b", data: { identifier: "b", url: "meetcal://x" } },
        { identifier: "c", data: { kind: "something-else", identifier: "c" } },
        { identifier: "d", data: {} },
        { identifier: "e", data: { kind: SESSION_REMINDER_KIND, triggerAtMs: 5, exact: false } },
        { identifier: "f", data: { kind: SESSION_REMINDER_KIND, triggerAtMs: 5, exact: "yes" } },
      ]),
    ).toEqual([
      { id: "a", triggerAtMs: 5, fireAtMs: null, exact: null },
      { id: "b", triggerAtMs: null, fireAtMs: null, exact: null },
      { id: "e", triggerAtMs: 5, fireAtMs: null, exact: false },
      { id: "f", triggerAtMs: 5, fireAtMs: null, exact: null },
    ]);
  });
});

describe("planReminderSync", () => {
  const savedIds = new Set(["kept", "moved", "missing", "past", "offline"]);
  const scheduled = [
    { id: "kept", triggerAtMs: 100 },
    { id: "moved", triggerAtMs: 100 },
    { id: "past", triggerAtMs: 50 },
    { id: "offline", triggerAtMs: 100 },
    { id: "unsaved", triggerAtMs: 100 },
  ];
  const desired = new Map([
    ["kept", reminder("kept", 100)],
    ["moved", reminder("moved", 200)],
    ["missing", reminder("missing", 300)],
  ]);
  const unresolvedIds = new Set(["offline"]);

  it("schedules what is missing or moved and cancels what is no longer wanted", () => {
    const plan = planReminderSync({ policy: "on", scheduled, savedIds, desired, unresolvedIds });
    expect(plan.cancel.sort()).toEqual(["past", "unsaved"]);
    expect(plan.schedule.map((r) => [r.session.id, r.triggerAtMs])).toEqual([
      ["moved", 200],
      ["missing", 300],
    ]);
  });

  it("cancels every reminder when reminders are off", () => {
    const plan = planReminderSync({ policy: "off", scheduled, savedIds, desired, unresolvedIds });
    expect(plan.cancel).toEqual(scheduled.map((r) => r.id));
    expect(plan.schedule).toEqual([]);
  });

  it("only cancels unsaved sessions' reminders while the subscription is unknown", () => {
    const plan = planReminderSync({ policy: "unknown", scheduled, savedIds, desired, unresolvedIds });
    expect(plan.cancel).toEqual(["unsaved"]);
    expect(plan.schedule).toEqual([]);
  });

  it("cancels everything for an empty (signed-out) list", () => {
    const plan = planReminderSync({
      policy: "on",
      scheduled,
      savedIds: new Set(),
      desired: new Map(),
      unresolvedIds: new Set(),
    });
    expect(plan.cancel).toEqual(scheduled.map((r) => r.id));
  });

  describe("exact alarms (Android 12+)", () => {
    const ids = new Set(["inexact", "exact", "older"]);
    const pending = [
      { id: "inexact", triggerAtMs: 100, exact: false },
      { id: "exact", triggerAtMs: 100, exact: true },
      { id: "older", triggerAtMs: 100, exact: null },
    ];
    const wanted = new Map([...ids].map((id) => [id, reminder(id, 100)]));
    const plan = (exactAlarms: boolean | null, desiredReminders = wanted) =>
      planReminderSync({
        policy: "on",
        scheduled: pending,
        savedIds: ids,
        desired: desiredReminders,
        unresolvedIds: new Set(),
        exactAlarms,
      });

    it("schedules again a reminder set inexact once exact alarms are allowed", () => {
      expect(plan(true).schedule.map((r) => r.session.id)).toEqual(["inexact", "older"]);
    });

    it("schedules again a reminder set exact once exact alarms are revoked (Android cancelled it)", () => {
      expect(plan(false).schedule.map((r) => r.session.id)).toEqual(["exact", "older"]);
    });

    it("leaves them alone where exactness is not tracked", () => {
      expect(plan(null).schedule).toEqual([]);
      expect(
        planReminderSync({
          policy: "on",
          scheduled: pending,
          savedIds: ids,
          desired: wanted,
          unresolvedIds: new Set(),
        }).schedule,
      ).toEqual([]);
    });

    it("keeps a pending reminder's fire time when the clock skew is unknown", () => {
      const unknownSkew = new Map([
        ["inexact", { ...reminder("inexact", 100, 90), skewUnknown: true }],
      ]);
      const pendingCorrected = [{ id: "inexact", triggerAtMs: 100, fireAtMs: 130, exact: false }];
      const result = planReminderSync({
        policy: "on",
        scheduled: pendingCorrected,
        savedIds: new Set(["inexact"]),
        desired: unknownSkew,
        unresolvedIds: new Set(),
        exactAlarms: true,
      });
      expect(result.schedule.map((r) => [r.session.id, r.fireAtMs])).toEqual([["inexact", 130]]);
    });
  });
});

describe("desiredReminders", () => {
  it("uses the schedule's current start time over the one saved", async () => {
    const { desired } = await resolveDesiredReminders(
      [saved("a")],
      deps({ readSchedule: jest.fn(() => Effect.succeed(MOVED_SCHEDULE)) }),
    );
    expect(desired.get("a")?.triggerAtMs).toBe(Date.parse("2099-06-20T13:00:00.000Z"));
    expect(desired.get("a")?.session.startTime).toBe("2:00 PM");
  });

  it("falls back to the saved time when the schedule does not have the session", async () => {
    const { desired } = await resolveDesiredReminders([saved("a")], deps());
    expect(desired.get("a")?.triggerAtMs).toBe(Date.parse("2099-06-20T10:00:00.000Z"));
  });

  it("leaves sessions whose meet zone is unknown unresolved", async () => {
    const { desired, unresolvedIds } = await resolveDesiredReminders(
      [saved("a"), saved("b", { startTime: "" })],
      deps({ timeZoneFor: jest.fn(() => Effect.succeed(null)) }),
    );
    expect(desired.size).toBe(0);
    expect([...unresolvedIds].sort()).toEqual(["a", "b"]);
  });

  it("reads the start time in the meet's own zone", async () => {
    const { desired } = await resolveDesiredReminders(
      [saved("a")],
      deps({ timeZoneFor: jest.fn(() => Effect.succeed("America/Los_Angeles")) }),
    );
    expect(desired.get("a")?.triggerAtMs).toBe(Date.parse("2099-06-20T17:00:00.000Z"));
  });

  it.each(UNUSABLE_SESSION_STARTS)("leaves a session with %s unresolved", async (_name, overrides, timeZone) => {
    const { desired, unresolvedIds } = await resolveDesiredReminders(
      [saved("a", { date: "2099-07-20", ...overrides })],
      deps({ timeZoneFor: jest.fn(() => Effect.succeed(timeZone)) }),
    );
    expect(desired.size).toBe(0);
    expect([...unresolvedIds]).toEqual(["a"]);
  });

  it("wants no reminder once its moment has passed", async () => {
    const { desired, unresolvedIds } = await resolveDesiredReminders(
      [saved("a", { startTime: "8:30 AM" })],
      deps(),
    );
    expect(desired.size).toBe(0);
    expect(unresolvedIds.size).toBe(0);
  });

  it("keeps only the soonest reminders under the OS's pending limit", async () => {
    const sessions = Array.from({ length: MAX_PENDING_REMINDERS + 5 }, (_, i) =>
      saved(`s${i}`, { sessionNumber: i + 1, date: `2099-07-${String((i % 28) + 1).padStart(2, "0")}` }),
    );
    const { desired } = await resolveDesiredReminders(sessions, deps());
    expect(desired.size).toBe(MAX_PENDING_REMINDERS);
    const latestKept = Math.max(...[...desired.values()].map((r) => r.triggerAtMs));
    const dropped = sessions.filter((s) => !desired.has(s.id));
    expect(dropped).toHaveLength(5);
    for (const session of dropped) {
      expect(Date.parse(`${session.date}T10:00:00.000Z`)).toBeGreaterThanOrEqual(latestKept);
    }
  });

  it("skips meets whose sessions are all in the past without looking up the zone", async () => {
    const d = deps();
    const { desired } = await resolveDesiredReminders(
      [saved("old", { meet: "Old Meet" as never, date: "2098-01-01" })],
      d,
    );
    expect(desired.size).toBe(0);
    expect(d.timeZoneFor).not.toHaveBeenCalled();
  });

  it("reminds a session whose saved day is past but whose schedule moved it ahead", async () => {
    const { desired } = await resolveDesiredReminders(
      [saved("a", { date: "2099-06-17" })],
      deps({ readSchedule: jest.fn(() => Effect.succeed(MOVED_SCHEDULE)) }),
    );
    expect(desired.get("a")?.triggerAtMs).toBe(Date.parse("2099-06-20T13:00:00.000Z"));
    expect(desired.get("a")?.session.date).toBe("2099-06-20");
  });
});

describe("sessionRemindersSynced", () => {
  it("replaces a moved alarm once, cancels on revocation and restores only eligible alarms", async () => {
    const alarms = new Map<string, Record<string, unknown>>([["other", { kind: "other" }]]);
    const device = deps({ permissionGranted: Effect.succeed(true) });
    mockListScheduled.mockImplementation(async () => [...alarms].map(([identifier, data]) => ({ identifier, data })));
    mockScheduleNotification.mockImplementation(async (_title, _body, _date, id, _session, data) => {
      if (id && data) alarms.set(id, data);
      return id;
    });
    mockCancelNotification.mockImplementation(async (id) => { alarms.delete(id); });
    try {
      const rows = [saved("a")];
      await syncSessionReminders(rows, true, device);
      expect(alarms.get("a")?.fireAtMs).toBe(Date.parse("2099-06-20T10:00:00Z"));
      device.readSchedule = () => Effect.succeed(MOVED_SCHEDULE);
      await syncSessionReminders(rows, true, device);
      await syncSessionReminders(rows, true, device);
      expect(mockScheduleNotification).toHaveBeenCalledTimes(2);
      expect(alarms.get("a")?.fireAtMs).toBe(Date.parse("2099-06-20T13:00:00Z"));
      await syncSessionReminders(rows, true, { ...device, permissionGranted: Effect.succeed(false) });
      expect([...alarms.keys()]).toEqual(["other"]);
      await syncSessionReminders(rows, true, device);
      expect(alarms.get("a")?.fireAtMs).toBe(Date.parse("2099-06-20T13:00:00Z"));
      await syncSessionReminders([], null, device);
      expect([...alarms.keys()]).toEqual(["other"]);
    } finally {
      mockScheduleNotification.mockResolvedValue("notification-id");
      mockCancelNotification.mockResolvedValue(undefined);
    }
  });

  it("counts unresolved and unrelated alarms against iOS capacity and keeps the soonest", async () => {
    const original = Platform.OS;
    try {
      Platform.OS = "ios";
      mockListScheduled.mockResolvedValue([
        ...Array.from({ length: 6 }, (_, i) => ({ identifier: `other${i}`, data: { kind: "other" } })),
        { identifier: "unknown", data: { kind: SESSION_REMINDER_KIND } },
        { identifier: "last", data: { kind: SESSION_REMINDER_KIND } },
      ]);
      const rows = [saved("unknown", { startTime: "" }), saved("last", { date: "2099-06-21" }),
        ...Array.from({ length: 57 }, (_, i) => saved(`early${i}`))];
      await syncSessionReminders(rows, true, deps());
      expect(mockScheduleNotification).toHaveBeenCalledTimes(57);
      expect(mockCancelNotification.mock.calls).toEqual([["last"]]);
    } finally {
      Platform.OS = original;
    }
  });

  it.each([true, false])("keeps the earliest alarm after a failed cancellation (later already armed: %s)", async (armed) => {
    const original = Platform.OS;
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      Platform.OS = "ios";
      mockListScheduled.mockResolvedValue([
        ...Array.from({ length: 62 }, (_, i) => ({ identifier: `other${i}`, data: { kind: "other" } })),
        { identifier: "gone", data: { kind: SESSION_REMINDER_KIND } },
        ...(armed ? [{ identifier: "later", data: { kind: SESSION_REMINDER_KIND, triggerAtMs: Date.parse("2099-06-21T10:00:00Z") } }] : []),
      ]);
      mockCancelNotification.mockRejectedValueOnce(new Error("busy"));
      await syncSessionReminders([saved("later", { date: "2099-06-21" }), saved("first")], true, deps());
      expect(mockCancelNotification.mock.calls).toEqual(armed ? [["gone"], ["later"]] : [["gone"]]);
      expect(mockScheduleNotification.mock.calls.map((call) => call[3])).toEqual(["first"]);
    } finally {
      Platform.OS = original;
      error.mockRestore();
    }
  });

  it("schedules a tagged reminder for a subscriber who never chose", async () => {
    await syncSessionReminders([saved("a")], true, deps());

    expect(mockScheduleNotification).toHaveBeenCalledWith(
      "Session Reminder",
      "Session 1 Red starts in 1 hour.",
      new Date("2099-06-20T10:00:00.000Z"),
      "a",
      expect.objectContaining({ id: "a", startTime: "11:00 AM", date: "2099-06-20" }),
      {
        kind: SESSION_REMINDER_KIND,
        triggerAtMs: Date.parse("2099-06-20T10:00:00.000Z"),
        fireAtMs: Date.parse("2099-06-20T10:00:00.000Z"),
      },
    );
  });

  describe("on the server's clock", () => {
    const HOUR_MS = 60 * 60 * 1000;
    const fastDevice = (overrides: Partial<ReminderSyncDeps> = {}) =>
      deps({
        now: () => new Date(NOW.getTime() + 2 * HOUR_MS),
        clockSkewMs: () => -2 * HOUR_MS,
        ...overrides,
      });

    it("fires at the right moment on a device clock two hours fast", async () => {
      await syncSessionReminders([saved("a")], true, fastDevice());

      const triggerAtMs = Date.parse("2099-06-20T10:00:00.000Z");
      expect(itemAt(mockScheduleNotification.mock.calls, 0)[2]).toEqual(new Date(triggerAtMs + 2 * HOUR_MS));
      expect(itemAt(mockScheduleNotification.mock.calls, 0)[5]).toEqual({
        kind: SESSION_REMINDER_KIND,
        triggerAtMs,
        fireAtMs: triggerAtMs + 2 * HOUR_MS,
      });
    });

    it("still reminds a session within the skew of the device's now", async () => {
      const { desired } = await resolveDesiredReminders(
        [saved("a", { startTime: "11:30 AM" })],
        deps({ now: () => new Date(Date.parse("2099-06-20T09:00:00.000Z") + 2 * HOUR_MS), clockSkewMs: () => -2 * HOUR_MS }),
      );
      expect(desired.get("a")?.triggerAtMs).toBe(Date.parse("2099-06-20T10:30:00.000Z"));
    });

    it("reschedules a reminder set before the device clock was found wrong", async () => {
      const triggerAtMs = Date.parse("2099-06-20T10:00:00.000Z");
      mockListScheduled.mockResolvedValue([
        { identifier: "a", data: { kind: SESSION_REMINDER_KIND, triggerAtMs } },
      ]);

      await syncSessionReminders([saved("a")], true, fastDevice());

      expect(mockScheduleNotification).toHaveBeenCalledTimes(1);
      expect(itemAt(mockScheduleNotification.mock.calls, 0)[2]).toEqual(new Date(triggerAtMs + 2 * HOUR_MS));
    });

    describe("before the first clock sample (a cold start offline)", () => {
      const triggerAtMs = Date.parse("2099-06-20T10:00:00.000Z");
      const corrected = {
        identifier: "a",
        data: { kind: SESSION_REMINDER_KIND, triggerAtMs, fireAtMs: triggerAtMs + 2 * HOUR_MS },
      };
      const noSample = (deviceNowMs: number) =>
        deps({ now: () => new Date(deviceNowMs), clockSkewMs: () => null });

      it("keeps a corrected reminder rather than moving it to the device's clock", async () => {
        mockListScheduled.mockResolvedValue([corrected]);

        await syncSessionReminders([saved("a")], true, noSample(NOW.getTime() + 2 * HOUR_MS));

        expect(mockScheduleNotification).not.toHaveBeenCalled();
        expect(mockCancelNotification).not.toHaveBeenCalled();
      });

      it("keeps a reminder that looks past only by the device's clock", async () => {
        mockListScheduled.mockResolvedValue([corrected]);

        await syncSessionReminders([saved("a")], true, noSample(triggerAtMs + HOUR_MS));

        expect(mockCancelNotification).not.toHaveBeenCalled();
        expect(mockScheduleNotification).not.toHaveBeenCalled();
      });

      it("schedules a missing reminder on the device's clock and marks it for correction", async () => {
        await syncSessionReminders([saved("a")], true, noSample(NOW.getTime()));

        expect(itemAt(mockScheduleNotification.mock.calls, 0)[2]).toEqual(new Date(triggerAtMs));
        expect(itemAt(mockScheduleNotification.mock.calls, 0)[5]).toEqual({
          kind: SESSION_REMINDER_KIND,
          triggerAtMs,
          fireAtMs: triggerAtMs,
        });
      });

      it("keeps a reminder whose meet looks days past only by the device's clock", async () => {
        mockListScheduled.mockResolvedValue([corrected]);

        await syncSessionReminders([saved("a")], true, noSample(NOW.getTime() + 2 * 24 * HOUR_MS));

        expect(mockCancelNotification).not.toHaveBeenCalled();
        expect(mockScheduleNotification).not.toHaveBeenCalled();
      });

      it("still moves a reminder whose session moved", async () => {
        mockListScheduled.mockResolvedValue([corrected]);

        await syncSessionReminders(
          [saved("a")],
          true,
          deps({ now: () => NOW, clockSkewMs: () => null, readSchedule: jest.fn(() => Effect.succeed(MOVED_SCHEDULE)) }),
        );

        expect(mockScheduleNotification).toHaveBeenCalledTimes(1);
        expect(itemAt(mockScheduleNotification.mock.calls, 0)[2]).toEqual(
          new Date("2099-06-20T13:00:00.000Z"),
        );
      });
    });

    it("leaves a reminder alone when the skew only jitters", async () => {
      const triggerAtMs = Date.parse("2099-06-20T10:00:00.000Z");
      mockListScheduled.mockResolvedValue([
        {
          identifier: "a",
          data: { kind: SESSION_REMINDER_KIND, triggerAtMs, fireAtMs: triggerAtMs + 2 * HOUR_MS + 40 },
        },
      ]);

      await syncSessionReminders([saved("a")], true, fastDevice());

      expect(mockScheduleNotification).not.toHaveBeenCalled();
    });
  });

  it("schedules nothing for a meet with no known zone (the default dependency)", async () => {
    mockFetchMeetByName.mockResolvedValue({
      time: { timeZone: "", timeZoneIdentifier: "America/New_York" },
      timeZoneUnknown: true,
    } as never);

    await syncSessionReminders([saved("a")], true, {
      ...deps(),
      timeZoneFor: defaultReminderSyncDeps.timeZoneFor,
    });

    expect(mockScheduleNotification).not.toHaveBeenCalled();
  });

  it("gives a free user no reminders, and cancels any left over, even with the flag on", async () => {
    await AsyncStorage.setItem(NOTIFICATION_ENABLED_KEY, "true");
    mockListScheduled.mockResolvedValue([{ identifier: "a", data: { identifier: "a" } }]);

    await syncSessionReminders([saved("a")], false, deps());

    expect(mockScheduleNotification).not.toHaveBeenCalled();
    expect(mockCancelNotification).toHaveBeenCalledWith("a");
  });

  it("cancels every reminder when the user turned them off", async () => {
    await AsyncStorage.setItem(NOTIFICATION_ENABLED_KEY, "false");
    mockListScheduled.mockResolvedValue([
      { identifier: "a", data: { kind: SESSION_REMINDER_KIND, triggerAtMs: 1 } },
    ]);

    await syncSessionReminders([saved("a")], true, deps());

    expect(mockCancelNotification).toHaveBeenCalledWith("a");
    expect(mockScheduleNotification).not.toHaveBeenCalled();
  });

  describe("exact alarms (Android 12+)", () => {
    const triggerAtMs = Date.parse("2099-06-20T10:00:00.000Z");

    it("records whether the reminder was set as an exact alarm", async () => {
      await syncSessionReminders([saved("a")], true, deps({ exactAlarms: Effect.succeed(false) }));

      expect(itemAt(mockScheduleNotification.mock.calls, 0)[5]).toEqual({
        kind: SESSION_REMINDER_KIND,
        triggerAtMs,
        fireAtMs: triggerAtMs,
        exact: false,
      });
    });

    it("sets a pending inexact reminder again, as exact, once the permission is granted", async () => {
      mockListScheduled.mockResolvedValue([
        { identifier: "a", data: { kind: SESSION_REMINDER_KIND, triggerAtMs, fireAtMs: triggerAtMs, exact: false } },
      ]);

      await syncSessionReminders([saved("a")], true, deps({ exactAlarms: Effect.succeed(true) }));

      expect(mockScheduleNotification).toHaveBeenCalledTimes(1);
      expect(itemAt(mockScheduleNotification.mock.calls, 0)[5]).toEqual(
        expect.objectContaining({ exact: true }),
      );
    });

    it("does not read the permission when reminders are off", async () => {
      await AsyncStorage.setItem(NOTIFICATION_ENABLED_KEY, "false");
      const exactAlarms = jest.fn(async () => true);

      await syncSessionReminders([saved("a")], true, deps({ exactAlarms: attempting(exactAlarms) }));

      expect(exactAlarms).not.toHaveBeenCalled();
    });
  });

  describe("alarms Android may have dropped (#902)", () => {
    const triggerAtMs = Date.parse("2099-06-20T10:00:00.000Z");
    const stored = (overrides: Record<string, unknown> = {}) => [
      { identifier: "a", data: { kind: SESSION_REMINDER_KIND, triggerAtMs, fireAtMs: triggerAtMs, exact: true, ...overrides } },
    ];
    const appStart = (overrides: Partial<ReminderSyncDeps> = {}) => {
      const armed = new Set<string>();
      return deps({ exactAlarms: Effect.succeed(true), armedReminders: () => armed, ...overrides });
    };

    it.each([true, false])("sets a stored reminder again once per app start (exact: %s)", async (exact) => {
      mockListScheduled.mockResolvedValue(stored({ exact }));
      const process = appStart({ exactAlarms: Effect.succeed(exact) });

      await syncSessionReminders([saved("a")], true, process);
      await syncSessionReminders([saved("a")], true, process);
      expect(mockScheduleNotification).toHaveBeenCalledTimes(1);
      const [, , fireAt, id, , extra] = itemAt(mockScheduleNotification.mock.calls, 0);
      expect([fireAt, id]).toEqual([new Date(triggerAtMs), "a"]);
      expect(extra).toMatchObject({ kind: SESSION_REMINDER_KIND, exact });
      expect(mockCancelNotification).not.toHaveBeenCalled();

      await syncSessionReminders([saved("a")], true, appStart({ exactAlarms: Effect.succeed(exact) }));
      expect(mockScheduleNotification).toHaveBeenCalledTimes(2);
    });

    it("does not set again a reminder this app start scheduled", async () => {
      const process = appStart();
      await syncSessionReminders([saved("a")], true, process);
      mockListScheduled.mockResolvedValue(stored());
      await syncSessionReminders([saved("a")], true, process);
      expect(mockScheduleNotification).toHaveBeenCalledTimes(1);
    });

    it("keeps the stored fire time, so a delivered reminder is not moved ahead and fired again", async () => {
      mockListScheduled.mockResolvedValue(stored({ fireAtMs: triggerAtMs - 30_000 }));
      await syncSessionReminders([saved("a")], true, appStart());
      expect(itemAt(mockScheduleNotification.mock.calls, 0)[2]).toEqual(new Date(triggerAtMs - 30_000));
    });

    it("leaves a reminder whose moment has passed alone", async () => {
      mockListScheduled.mockResolvedValue(stored());
      await syncSessionReminders([saved("a")], true, appStart({ now: () => new Date(triggerAtMs + 1) }));
      expect(mockScheduleNotification).not.toHaveBeenCalled();
      expect(mockCancelNotification).toHaveBeenCalledWith("a");
    });

    it("waits for a known subscription, and tries again after the OS refused", async () => {
      const error = jest.spyOn(console, "error").mockImplementation(() => {});
      mockListScheduled.mockResolvedValue(stored());
      const process = appStart();

      await syncSessionReminders([saved("a")], null, process);
      expect(mockScheduleNotification).not.toHaveBeenCalled();

      mockScheduleNotification.mockRejectedValueOnce(new Error("denied"));
      await syncSessionReminders([saved("a")], true, process);
      await syncSessionReminders([saved("a")], true, process);
      await syncSessionReminders([saved("a")], true, process);
      expect(mockScheduleNotification).toHaveBeenCalledTimes(2);
      error.mockRestore();
    });

    it("sets nothing again when reminders are off", async () => {
      await AsyncStorage.setItem(NOTIFICATION_ENABLED_KEY, "false");
      mockListScheduled.mockResolvedValue(stored());
      await syncSessionReminders([saved("a")], true, appStart());
      expect(mockScheduleNotification).not.toHaveBeenCalled();
    });

    it("applies to Android only: the iOS list is the system's own", () => {
      const original = Platform.OS;
      try {
        Platform.OS = "android";
        expect(defaultReminderSyncDeps.armedReminders?.()).toBeInstanceOf(Set);
        Platform.OS = "ios";
        expect(defaultReminderSyncDeps.armedReminders?.()).toBeNull();
      } finally {
        Platform.OS = original;
      }
    });
  });

  it("does not touch a reminder that is already right", async () => {
    mockListScheduled.mockResolvedValue([
      {
        identifier: "a",
        data: { kind: SESSION_REMINDER_KIND, triggerAtMs: Date.parse("2099-06-20T10:00:00.000Z") },
      },
    ]);

    await syncSessionReminders([saved("a")], true, deps());

    expect(mockScheduleNotification).not.toHaveBeenCalled();
    expect(mockCancelNotification).not.toHaveBeenCalled();
  });

  it.each([
    ["the stored choice", () => jest.spyOn(AsyncStorage, "getItem").mockRejectedValueOnce(new Error("damaged")), {}],
    ["the phone's permission", () => undefined, { permissionGranted: Effect.fail(new Error("binder")) }],
    ["the phone's permission, for a bug,", () => undefined, { permissionGranted: Effect.die(new Error("bug")) }],
  ])("keeps what is scheduled when %s cannot be read", async (_name, broken, overrides) => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    mockListScheduled.mockResolvedValue([
      { identifier: "a", data: { kind: SESSION_REMINDER_KIND, triggerAtMs: 1 } },
      { identifier: "gone", data: { kind: SESSION_REMINDER_KIND, triggerAtMs: 1 } },
    ]);
    broken();

    await syncSessionReminders([saved("a")], true, deps(overrides));

    expect(mockCancelNotification.mock.calls).toEqual([["gone"]]);
    expect(mockScheduleNotification).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it.each([
    ["fails", Effect.fail(new Error("damaged"))],
    ["throws a bug", Effect.die(new Error("bug"))],
  ])("still sets every other meet's reminders when one meet's read %s", async (_name, broken) => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const forBrokenMeet = <A>(meet: string, answer: A) => (meet === "Broken Meet" ? broken : Effect.succeed(answer));
    mockListScheduled.mockResolvedValue([{ identifier: "b", data: { kind: SESSION_REMINDER_KIND, triggerAtMs: 1 } }]);

    await syncSessionReminders(
      [saved("b", { meet: "Broken Meet" as never }), saved("a")],
      true,
      deps({
        readSchedule: (meet) => forBrokenMeet(meet, [] as Schedule),
        timeZoneFor: (meet) => forBrokenMeet(meet, "UTC"),
      }),
    );

    expect(mockScheduleNotification.mock.calls.map((call) => call[3])).toEqual(["a"]);
    expect(mockCancelNotification).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it("falls back to the saved time when only the schedule cannot be read", async () => {
    await syncSessionReminders([saved("a")], true, deps({ readSchedule: () => Effect.die(new Error("bug")) }));
    expect(itemAt(mockScheduleNotification.mock.calls, 0)[2]).toEqual(new Date("2099-06-20T10:00:00.000Z"));
  });

  it("logs a bug inside the sync as the sync's own failure", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const bug = new Error("bug");

    await expect(syncSessionReminders([saved("a")], true, deps({ exactAlarms: Effect.die(bug) }))).resolves.toBeUndefined();

    expect(error.mock.calls).toEqual([["Session reminders: sync failed", bug]]);
    error.mockRestore();
  });

  it("sets the later reminders after one of them hits a bug", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const bug = new Error("bug");
    const armed = new Set<string>();
    jest.spyOn(armed, "add").mockImplementationOnce(() => {
      throw bug;
    });

    await syncSessionReminders([saved("a"), saved("b", { date: "2099-06-21" })], true, deps({ armedReminders: () => armed }));

    expect(mockScheduleNotification.mock.calls.map((call) => call[3])).toEqual(["a", "b"]);
    expect(error).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith("Session reminders: could not schedule a", bug);
    error.mockRestore();
  });

  it("logs the failure when the scheduled reminders cannot be listed", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const refused = new Error("binder");
    mockListScheduled.mockRejectedValueOnce(refused);

    await expect(syncSessionReminders([saved("a")], true, deps())).resolves.toBeUndefined();

    expect(error.mock.calls).toEqual([["Session reminders: sync failed", refused]]);
    expect(mockScheduleNotification).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it("logs rather than throws when the OS refuses", async () => {
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    mockScheduleNotification.mockRejectedValueOnce(new Error("denied"));
    mockListScheduled.mockResolvedValueOnce([{ identifier: "gone", data: { identifier: "gone" } }]);
    mockCancelNotification.mockRejectedValueOnce(new Error("busy"));

    await expect(syncSessionReminders([saved("a")], true, deps())).resolves.toBeUndefined();

    expect(errorSpy).toHaveBeenCalledTimes(2);
    errorSpy.mockRestore();
  });
});

describe("createReminderSyncRunner", () => {
  it("runs one sync at a time and only the latest of those queued meanwhile", async () => {
    const runner = createReminderSyncRunner();
    const ran: string[] = [];
    let release: () => void = () => {};
    const first = promised(runner.run(
      Effect.callback<void>((resume) => {
        ran.push("first");
        release = () => resume(Effect.void);
      }),
    ));
    const noted = (name: string) => Effect.sync(() => void ran.push(name));
    void promised(runner.run(noted("stale")));
    const last = promised(runner.run(noted("latest")));

    release();
    await first;
    await last;
    expect(ran).toEqual(["first", "latest"]);
  });

  it("logs a sync that throws and still runs the next one", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const runner = createReminderSyncRunner();
    const bug = new Error("bug");
    const ran = jest.fn();

    await promised(runner.run(Effect.die(bug)));
    await promised(runner.run(Effect.sync(ran)));

    expect(error.mock.calls).toEqual([["Session reminders: sync task failed", bug]]);
    expect(ran).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });
});

describe("reminderClockSkewMs", () => {
  const T = 1_000_000_000;
  it("is null before any sample and the sample's skew after, however large", () => {
    expect(reminderClockSkewMs(null, T)).toBeNull();
    expect(reminderClockSkewMs({ skewMs: 1500, sampledAt: T - 1 }, T)).toBe(1500);
    expect(reminderClockSkewMs({ skewMs: -2 * 60 * 60 * 1000, sampledAt: T }, T)).toBe(-2 * 60 * 60 * 1000);
    expect(reminderClockSkewMs({ skewMs: Number.NaN, sampledAt: T }, T)).toBeNull();
  });

  it("is unknown for a sample too old, or taken in the device's future (clock set back)", () => {
    expect(reminderClockSkewMs({ skewMs: 1500, sampledAt: T - REMINDER_CLOCK_SAMPLE_MAX_AGE_MS }, T)).toBe(1500);
    expect(reminderClockSkewMs({ skewMs: 1500, sampledAt: T - REMINDER_CLOCK_SAMPLE_MAX_AGE_MS - 1 }, T)).toBeNull();
    expect(reminderClockSkewMs({ skewMs: 1500, sampledAt: T + 60_000 }, T)).toBeNull();
  });
});
