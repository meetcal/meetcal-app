import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Notifications from "expo-notifications";
import {
  reminderPermission,
  reminderPreference,
  remindersSet,
  resolveRemindersPolicy,
  subscribeToReminderPreference,
} from "@/lib/reminder-preference";
import { mockReminderChannel } from "@/test-support/mocked-notifications";
import { promising } from "@/test-support/promising";
import { NOTIFICATION_ENABLED_KEY } from "@/utils/notifications";

jest.mock("@/utils/notifications", () => jest.requireActual<typeof import("@/test-support/mocked-notifications")>("@/test-support/mocked-notifications").mockedNotifications);
jest.mock("expo-notifications", () => ({
  getPermissionsAsync: jest.fn(),
  requestPermissionsAsync: jest.fn(),
}));

const readReminderPreference = promising(() => reminderPreference);
const requestReminderPermission = promising(() => reminderPermission);
const setRemindersEnabled = promising(remindersSet);

beforeEach(async () => {
  await AsyncStorage.clear();
});

describe("resolveRemindersPolicy", () => {
  it.each([
    [true, true, "on"],
    [null, true, "on"],
    [true, false, "off"],
    [null, false, "off"],
    [false, true, "off"],
    [false, null, "off"],
    [true, null, "unknown"],
    [null, null, "unknown"],
  ] as const)("preference %p, subscribed %p: %s", (preference, isSubscribed, policy) => {
    expect(resolveRemindersPolicy(preference, isSubscribed)).toBe(policy);
  });
});

describe("the stored preference", () => {
  it("is null until the user chooses", async () => {
    await expect(readReminderPreference()).resolves.toBeNull();
    await AsyncStorage.setItem(NOTIFICATION_ENABLED_KEY, "garbage");
    await expect(readReminderPreference()).resolves.toBeNull();
  });

  it("stores the choice and tells subscribers", async () => {
    const listener = jest.fn();
    const unsubscribe = subscribeToReminderPreference(listener);

    await setRemindersEnabled(true);
    await expect(readReminderPreference()).resolves.toBe(true);
    unsubscribe();
    await setRemindersEnabled(false);

    await expect(readReminderPreference()).resolves.toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe("reminderPermission", () => {
  const phoneAnswers = (current: string, asked: string) => {
    jest.mocked(Notifications.getPermissionsAsync).mockResolvedValue({ status: current } as never);
    jest.mocked(Notifications.requestPermissionsAsync).mockReset().mockResolvedValue({ status: asked } as never);
  };

  it("asks once, then says the phone's settings block it", async () => {
    phoneAnswers("undetermined", "denied");
    await expect(requestReminderPermission()).resolves.toBe("declined");
    await expect(requestReminderPermission()).resolves.toBe("blocked");
    expect(Notifications.requestPermissionsAsync).toHaveBeenCalledTimes(1);
  });

  it("creates the reminders channel before it asks, and tells subscribers of a grant", async () => {
    const order: string[] = [];
    phoneAnswers("undetermined", "granted");
    mockReminderChannel.mockImplementationOnce(async () => void order.push("channel"));
    jest.mocked(Notifications.requestPermissionsAsync).mockImplementationOnce((async () => {
      order.push("asked");
      return { status: "granted" };
    }) as never);
    const unsubscribe = subscribeToReminderPreference(() => order.push("told"));

    await expect(requestReminderPermission()).resolves.toBe("granted");
    unsubscribe();

    expect(order).toEqual(["channel", "asked", "told"]);
  });

  it("is granted without asking when the phone already allows it", async () => {
    phoneAnswers("granted", "denied");
    await expect(requestReminderPermission()).resolves.toBe("granted");
    expect(Notifications.requestPermissionsAsync).not.toHaveBeenCalled();
  });
});
