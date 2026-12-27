import * as Effect from "effect/Effect";
import { Platform } from "react-native";
import { promising } from "@/test-support/promising";
import { getNotificationDeepLink, normalizeDeepLinkHref } from "@/utils/deepLinks";
const mockScheduleNotificationAsync = jest.fn(async (_request: unknown) => "notif-1");
const mockCancelScheduledNotificationAsync = jest.fn(async (_id: string) => {});
const mockSetNotificationHandler = jest.fn();
const mockSetNotificationChannelAsync = jest.fn(async (_id: string, _channel: unknown) => null);

jest.mock("expo-notifications", () => ({
  AndroidNotificationPriority: { HIGH: "high" },
  AndroidImportance: { MAX: 5 },
  SchedulableTriggerInputTypes: { TIME_INTERVAL: "timeInterval", DATE: "date" },
  setNotificationHandler: (handler: unknown) => mockSetNotificationHandler(handler),
  setNotificationChannelAsync: (id: string, channel: unknown) =>
    mockSetNotificationChannelAsync(id, channel),
  scheduleNotificationAsync: (request: unknown) => mockScheduleNotificationAsync(request),
  cancelScheduledNotificationAsync: (id: string) => mockCancelScheduledNotificationAsync(id),
}));


const {
  ANDROID_NOTIFICATION_CHANNEL_ID,
  notificationCancelled,
  notificationScheduled,
  reminderChannel,
  resetReminderChannelForTests,
} = require("@/utils/notifications") as typeof import("@/utils/notifications");

const cancelNotification = promising(notificationCancelled);
const ensureReminderChannel = promising(() => reminderChannel);
const scheduleNotification = promising(notificationScheduled);

const NOW = Date.UTC(2026, 5, 20, 15, 0, 0);

type ScheduledRequest = {
  content: { title: string; body: string; data: Record<string, unknown> };
  trigger: { type: string; date: number; channelId?: string };
  identifier?: string;
};

function lastRequest(): ScheduledRequest {
  return mockScheduleNotificationAsync.mock.calls.at(-1)![0] as ScheduledRequest;
}

beforeEach(() => {
  mockScheduleNotificationAsync.mockClear();
  mockCancelScheduledNotificationAsync.mockReset().mockResolvedValue(undefined);
  jest.spyOn(Date, "now").mockReturnValue(NOW);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("notification handler", () => {
  it("is registered at import to show saved-session reminders in the foreground", async () => {
    expect(mockSetNotificationHandler).toHaveBeenCalledTimes(1);
    const { handleNotification } = mockSetNotificationHandler.mock.calls[0][0] as {
      handleNotification: () => Promise<Record<string, boolean>>;
    };
    await expect(handleNotification()).resolves.toMatchObject({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
    });
  });
});

describe("notificationScheduled", () => {
  it("schedules a wall-clock trigger at the instant", async () => {
    const trigger = new Date(NOW + 90_999);
    await expect(
      scheduleNotification("Session soon", "Session 4 starts in 30 min", trigger, "sess-4"),
    ).resolves.toBe("notif-1");

    const request = lastRequest();
    expect(request.trigger).toEqual({
      type: "date",
      date: NOW + 90_999,
      channelId: "default",
    });
    expect(request.identifier).toBe("sess-4");
    expect(request.content).toMatchObject({ title: "Session soon", body: "Session 4 starts in 30 min" });
    expect(request.content.data).toEqual({ identifier: "sess-4", url: undefined });
  });

  it.each([
    ["in the past", NOW - 60_000],
    ["now", NOW],
    ["that is not a date", Number.NaN],
  ])("does not schedule a trigger %s", async (_label, at) => {
    await expect(scheduleNotification("t", "b", new Date(at), "id")).resolves.toBeUndefined();
    expect(mockScheduleNotificationAsync).not.toHaveBeenCalled();
  });

  it("carries a session deep link that opens schedule details with its params", async () => {
    await scheduleNotification("t", "b", new Date(NOW + 60_000), "sess-4", {
      meet: "2026 USAW Nationals",
      sessionNumber: 4,
      platform: "Red",
      weightClass: "89kg",
      startTime: "2026-06-20T10:00:00",
      date: "2026-06-20",
    });

    const link = getNotificationDeepLink(lastRequest().content.data);
    expect(link).not.toBeNull();
    const href = normalizeDeepLinkHref(link!);
    expect(typeof href).toBe("string");
    const [path, query] = (href as string).split("?");
    expect(path).toBe("/shared-screens/schedule-details");
    expect(Object.fromEntries(new URLSearchParams(query))).toEqual({
      meet: "2026 USAW Nationals",
      sessionNumber: "4",
      platform: "Red",
      weightClass: "89kg",
      startTime: "2026-06-20T10:00:00",
      date: "2026-06-20",
    });
  });

  it("propagates a scheduling failure", async () => {
    mockScheduleNotificationAsync.mockRejectedValueOnce(new Error("permission denied"));
    await expect(scheduleNotification("t", "b", new Date(NOW + 60_000))).rejects.toThrow(
      "permission denied",
    );
  });
});

describe("reminderChannel", () => {
  beforeEach(() => {
    resetReminderChannelForTests();
    mockSetNotificationChannelAsync.mockReset();
    mockSetNotificationChannelAsync.mockResolvedValue(null);
  });

  it("creates the named, high-importance reminders channel once on Android", async () => {
    jest.replaceProperty(Platform, "OS", "android");

    await ensureReminderChannel();
    await ensureReminderChannel();
    await scheduleNotification("t", "b", new Date(NOW + 60_000), "sess-4");

    expect(mockSetNotificationChannelAsync).toHaveBeenCalledTimes(1);
    expect(mockSetNotificationChannelAsync).toHaveBeenCalledWith(ANDROID_NOTIFICATION_CHANNEL_ID, {
      name: "Session reminders",
      importance: 5,
      vibrationPattern: [0, 250, 250, 250],
      lightColor: "#FF231F7C",
    });
  });

  it("creates the channel once when two reminders are set at the same moment", async () => {
    jest.replaceProperty(Platform, "OS", "android");

    await Promise.all(["sess-4", "sess-5"].map((id) => scheduleNotification("t", "b", new Date(NOW + 60_000), id)));

    expect(mockSetNotificationChannelAsync).toHaveBeenCalledTimes(1);
  });

  it("creates the channel before scheduling, however reminders were reached", async () => {
    jest.replaceProperty(Platform, "OS", "android");
    const order: string[] = [];
    mockSetNotificationChannelAsync.mockImplementation(async () => {
      order.push("channel");
      return null;
    });
    mockScheduleNotificationAsync.mockImplementationOnce(async () => {
      order.push("schedule");
      return "notif-1";
    });

    await scheduleNotification("t", "b", new Date(NOW + 60_000), "sess-4");

    expect(order).toEqual(["channel", "schedule"]);
  });

  it("logs a failure, still schedules, and tries again next time", async () => {
    jest.replaceProperty(Platform, "OS", "android");
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    mockSetNotificationChannelAsync.mockRejectedValueOnce(new Error("binder"));

    await expect(scheduleNotification("t", "b", new Date(NOW + 60_000))).resolves.toBe("notif-1");
    await ensureReminderChannel();

    expect(mockSetNotificationChannelAsync).toHaveBeenCalledTimes(2);
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });

  it("does nothing on iOS", async () => {
    jest.replaceProperty(Platform, "OS", "ios");
    await ensureReminderChannel();
    expect(mockSetNotificationChannelAsync).not.toHaveBeenCalled();
  });
});

describe("notificationCancelled", () => {
  it("cancels by identifier", async () => {
    await cancelNotification("sess-4");
    expect(mockCancelScheduledNotificationAsync).toHaveBeenCalledWith("sess-4");
  });

  it("fails with the original error", async () => {
    const original = new Error("no such notification");
    mockCancelScheduledNotificationAsync.mockRejectedValueOnce(original);
    await expect(cancelNotification("sess-4")).rejects.toBe(original);
  });

  it("says what a non-Error rejection was", async () => {
    mockCancelScheduledNotificationAsync.mockRejectedValueOnce("boom");
    await expect(Effect.runPromise(notificationCancelled("x"))).rejects.toThrow("boom");
  });
});
