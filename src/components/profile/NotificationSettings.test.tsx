import React from "react";
import { Alert, AppState, Platform, Switch } from "react-native";
import { act, type ReactTestRenderer } from "react-test-renderer";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Notifications from "expo-notifications";
import type { PremiumAccess } from "@/lib/premium-access";
import { NOTIFICATION_ENABLED_KEY } from "@/utils/notifications";
import { subscribeToReminderPreference } from "@/lib/reminder-preference";
import { NotificationSettings } from "@/components/profile/NotificationSettings";
import { showToast } from "@/lib/toast";
import { itemAt } from "@/test-support/checked-access";
import { flushEffects } from "@/test-support/async";
import { renderTree } from "@/test-support/render";
import { type SubscriptionAnswer, subscriptionAnswer } from "@/test-support/subscription-answer";

jest.mock("@/lib/toast", () => ({ showToast: jest.fn() }));
const mockRequireAuth = jest.fn(() => true);
jest.mock("@/hooks/useAuthGuard", () => ({ useAuthGuard: () => ({ requireAuth: mockRequireAuth }) }));
const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
let mockSubscription: SubscriptionAnswer;
jest.mock("@/contexts/SubscriptionContext", () => ({ useSubscription: () => mockSubscription }));
jest.mock("expo-notifications", () => ({
  AndroidImportance: { MAX: 5 },
  setNotificationHandler: jest.fn(),
  getPermissionsAsync: jest.fn(async () => ({ status: "granted" })),
  requestPermissionsAsync: jest.fn(async () => ({ status: "granted" })),
  setNotificationChannelAsync: jest.fn(async () => undefined),
  getExactAlarmPermissionsAsync: jest.fn(async () => ({ granted: true })),
  requestExactAlarmPermissionsAsync: jest.fn(async () => ({ granted: true })),
}));

const mockGetPermissions = Notifications.getPermissionsAsync as jest.Mock;
const mockRequestPermissions = Notifications.requestPermissionsAsync as jest.Mock;
const mockGetExactAlarms = Notifications.getExactAlarmPermissionsAsync as jest.Mock;

async function mount(access: PremiumAccess): Promise<ReactTestRenderer> {
  mockSubscription = subscriptionAnswer(access);
  const renderer = renderTree(<NotificationSettings />);
  await flushEffects();
  return renderer;
}

function theSwitch(renderer: ReactTestRenderer) {
  return renderer.root.findByType(Switch);
}

describe("NotificationSettings", () => {
  let setItemSpy: jest.SpyInstance;

  beforeEach(async () => {
    jest.clearAllMocks();
    await AsyncStorage.clear();
    await AsyncStorage.setItem("hasCheckedNotifications", "true");
    setItemSpy = jest.spyOn(AsyncStorage, "setItem");
    jest.spyOn(Alert, "alert").mockImplementation(() => {});
    jest.spyOn(console, "log").mockImplementation(() => {});
    mockGetPermissions.mockResolvedValue({ status: "granted" });
    mockGetExactAlarms.mockResolvedValue({ granted: true });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function reminderWrites(): unknown[] {
    return setItemSpy.mock.calls
      .filter(([key]) => key === NOTIFICATION_ENABLED_KEY)
      .map(([, value]) => value);
  }

  it("auto-enables once for a subscriber who has never chosen", async () => {
    const renderer = await mount("granted");

    expect(reminderWrites()).toEqual(["true"]);
    expect(theSwitch(renderer).props.value).toBe(true);
  });

  it("keeps reminders off after the user turns them off on the same visit", async () => {
    await AsyncStorage.setItem(NOTIFICATION_ENABLED_KEY, "true");
    setItemSpy.mockClear();
    const renderer = await mount("granted");
    expect(theSwitch(renderer).props.value).toBe(true);
    const onPreferenceChange = jest.fn();
    const unsubscribe = subscribeToReminderPreference(onPreferenceChange);

    await act(async () => {
      theSwitch(renderer).props.onValueChange();
    });
    await flushEffects();
    unsubscribe();

    expect(onPreferenceChange).toHaveBeenCalledTimes(1);
    expect(reminderWrites()).toEqual(["false"]);
    await expect(AsyncStorage.getItem(NOTIFICATION_ENABLED_KEY)).resolves.toBe("false");
    expect(theSwitch(renderer).props.value).toBe(false);
  });

  it("does not re-enable reminders the user turned off on an earlier visit", async () => {
    await AsyncStorage.setItem(NOTIFICATION_ENABLED_KEY, "false");
    setItemSpy.mockClear();

    const renderer = await mount("granted");

    expect(reminderWrites()).toEqual([]);
    expect(mockGetPermissions).not.toHaveBeenCalled();
    expect(mockRequestPermissions).not.toHaveBeenCalled();
    expect(theSwitch(renderer).props.value).toBe(false);
  });

  it("fails closed on an unknown subscription: disabled switch, no prompt, no write", async () => {
    await AsyncStorage.removeItem("hasCheckedNotifications");
    setItemSpy.mockClear();

    const renderer = await mount("unknown");

    expect(theSwitch(renderer).props.disabled).toBe(true);
    expect(theSwitch(renderer).props.value).toBe(false);
    expect(mockGetPermissions).not.toHaveBeenCalled();
    expect(mockRequestPermissions).not.toHaveBeenCalled();
    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it("tells a tap on an unknown subscription it can't confirm it, without the paywall", async () => {
    const renderer = await mount("unknown");
    const row = itemAt(renderer.root.findAll(
      (node) => typeof node.props.onPress === "function" && node.props.disabled === false,
    ), 0);

    await act(async () => {
      row.props.onPress();
    });
    await flushEffects();

    expect(Alert.alert).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringMatching(/couldn't check your subscription/) }),
    );
  });

  it("keeps showing the default-on policy, with no toast, when the first-run write fails", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    const realSetItem = setItemSpy.getMockImplementation();
    let failed = false;
    setItemSpy.mockImplementation(async (key: string, value: string) => {
      if (key === NOTIFICATION_ENABLED_KEY && !failed) {
        failed = true;
        throw new Error("storage full");
      }
      return realSetItem ? realSetItem(key, value) : undefined;
    });

    const renderer = await mount("granted");

    expect(failed).toBe(true);
    expect(theSwitch(renderer).props.value).toBe(true);
    expect(showToast).not.toHaveBeenCalled();
  });

  it("puts the switch back and says so when the user's change cannot be stored", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    await AsyncStorage.setItem(NOTIFICATION_ENABLED_KEY, "true");
    const renderer = await mount("granted");
    const full = new Error("storage full");
    setItemSpy.mockRejectedValueOnce(full);

    await act(async () => {
      theSwitch(renderer).props.onValueChange();
    });
    await flushEffects();

    expect(theSwitch(renderer).props.value).toBe(true);
    expect(theSwitch(renderer).props.disabled).toBe(false);
    expect(showToast).toHaveBeenCalledWith({
      type: "error",
      message: "Failed to update notification settings. Please try again.",
    });
    expect(error).toHaveBeenCalledWith("Error toggling notifications:", full);
  });

  it("puts the switch back and says so when a listener to the change has a bug", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    await AsyncStorage.setItem(NOTIFICATION_ENABLED_KEY, "true");
    const renderer = await mount("granted");
    const unsubscribe = subscribeToReminderPreference(() => {
      throw new Error("bug");
    });

    await act(async () => {
      theSwitch(renderer).props.onValueChange();
    });
    await flushEffects();
    unsubscribe();

    expect(theSwitch(renderer).props.value).toBe(true);
    expect(theSwitch(renderer).props.disabled).toBe(false);
    expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
  });

  it("shows reminders off, and turns nothing on, when the stored choice cannot be read", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    jest.spyOn(AsyncStorage, "getItem").mockRejectedValueOnce(new Error("damaged"));

    const renderer = await mount("granted");

    expect(theSwitch(renderer).props.value).toBe(false);
    expect(reminderWrites()).toEqual([]);
    expect(showToast).not.toHaveBeenCalled();
  });

  it("auto-enables while the sign-in check is still resolving, without a toast", async () => {
    mockRequireAuth.mockReturnValue(false);
    try {
      const renderer = await mount("granted");

      expect(reminderWrites()).toEqual(["true"]);
      expect(theSwitch(renderer).props.value).toBe(true);
      expect(showToast).not.toHaveBeenCalled();
    } finally {
      mockRequireAuth.mockReturnValue(true);
    }
  });

  it("shows reminders on for a subscriber who never chose, and a tap meanwhile cannot be overwritten", async () => {
    let answer!: (value: { status: string }) => void;
    mockGetPermissions.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const renderer = await mount("granted");

    expect(reminderWrites()).toEqual([]);
    expect(theSwitch(renderer).props.value).toBe(true);
    expect(theSwitch(renderer).props.disabled).toBe(true);

    await act(async () => {
      theSwitch(renderer).props.onValueChange(false);
    });
    await act(async () => {
      answer({ status: "granted" });
    });
    await flushEffects();

    expect(reminderWrites()).toEqual(["true"]);
    expect(theSwitch(renderer).props.disabled).toBe(false);

    await act(async () => {
      theSwitch(renderer).props.onValueChange(false);
    });
    await flushEffects();

    expect(reminderWrites()).toEqual(["true", "false"]);
    expect(theSwitch(renderer).props.value).toBe(false);
  });

  describe("on Android 14", () => {
    let foreground: ((state: string) => void) | undefined;

    beforeEach(() => {
      jest.replaceProperty(Platform, "OS", "android");
      jest.spyOn(Platform, "Version", "get").mockReturnValue(34);
      foreground = undefined;
      jest.spyOn(AppState, "addEventListener").mockImplementation((_type, listener) => {
        foreground = listener as (state: string) => void;
        return { remove: jest.fn() } as unknown as ReturnType<typeof AppState.addEventListener>;
      });
    });

    function exactAlarmAlerts(): unknown[][] {
      return (Alert.alert as jest.Mock).mock.calls.filter(
        ([title]) => title === "Get Reminders on Time",
      );
    }

    function text(renderer: ReactTestRenderer): string {
      return JSON.stringify(renderer.toJSON());
    }

    async function tap(renderer: ReactTestRenderer): Promise<void> {
      await act(async () => {
        theSwitch(renderer).props.onValueChange();
      });
      await flushEffects();
    }

    it("offers the exact-alarm settings each time the user turns reminders on while denied", async () => {
      mockGetExactAlarms.mockResolvedValue({ granted: false });
      await AsyncStorage.setItem(NOTIFICATION_ENABLED_KEY, "false");
      setItemSpy.mockClear();
      const renderer = await mount("granted");

      for (let i = 0; i < 3; i += 1) await tap(renderer);

      expect(reminderWrites()).toEqual(["true", "false", "true"]);
      expect(exactAlarmAlerts()).toHaveLength(2);
    });

    it("shows no Alarms & reminders note when exact alarms are allowed", async () => {
      mockGetExactAlarms.mockResolvedValue({ granted: true });
      await AsyncStorage.setItem(NOTIFICATION_ENABLED_KEY, "false");
      setItemSpy.mockClear();
      const renderer = await mount("granted");

      await tap(renderer);

      expect(reminderWrites()).toEqual(["true"]);
      expect(text(renderer)).not.toContain("Alarms & reminders");
    });

    it("says reminders may arrive late only while denied, and pops nothing for the first-run default", async () => {
      mockGetExactAlarms.mockResolvedValue({ granted: false });
      const renderer = await mount("granted");

      expect(reminderWrites()).toEqual(["true"]);
      expect(exactAlarmAlerts()).toHaveLength(0);
      expect(text(renderer)).toContain("Alarms & reminders is off for MeetCal");
    });

    it("drops the note when the user comes back from settings with it allowed", async () => {
      mockGetExactAlarms.mockResolvedValue({ granted: false });
      const renderer = await mount("granted");
      expect(text(renderer)).toContain("may arrive late");

      mockGetExactAlarms.mockResolvedValue({ granted: true });
      await act(async () => {
        foreground?.("active");
      });
      await flushEffects();

      expect(text(renderer)).not.toContain("may arrive late");
    });

    it("hedges when the permission cannot be read", async () => {
      jest.spyOn(console, "warn").mockImplementation(() => {});
      mockGetExactAlarms.mockRejectedValue(new Error("UnavailabilityError"));
      await AsyncStorage.setItem(NOTIFICATION_ENABLED_KEY, "false");
      const renderer = await mount("granted");

      await tap(renderer);

      expect(text(renderer)).toContain("If Alarms & reminders is off");
    });
  });

  describe("when the OS permission is denied", () => {
    function permissionAlerts(): unknown[] {
      return (Alert.alert as jest.Mock).mock.calls.filter(
        ([title]) => title === "Permission Required",
      );
    }

    it("records a denied first-run prompt as off so later visits do not re-prompt", async () => {
      await AsyncStorage.removeItem("hasCheckedNotifications");
      mockGetPermissions.mockResolvedValue({ status: "denied" });
      mockRequestPermissions.mockResolvedValue({ status: "denied" });

      const first = await mount("granted");
      await act(async () => first.unmount());
      const second = await mount("granted");

      expect(permissionAlerts()).toHaveLength(0);
      expect(mockRequestPermissions).toHaveBeenCalledTimes(1);
      await expect(AsyncStorage.getItem(NOTIFICATION_ENABLED_KEY)).resolves.toBe("false");
      expect(theSwitch(second).props.value).toBe(false);
    });

    it("does not alert on an auto-enable after the prompt was already shown", async () => {
      mockGetPermissions.mockResolvedValue({ status: "denied" });

      const first = await mount("granted");
      await act(async () => first.unmount());
      await mount("granted");

      expect(permissionAlerts()).toHaveLength(0);
      expect(mockGetPermissions).toHaveBeenCalledTimes(1);
      expect(mockRequestPermissions).not.toHaveBeenCalled();
      expect(reminderWrites()).toEqual(["false"]);
    });

    it("still explains the denied permission when the user taps the switch", async () => {
      await AsyncStorage.setItem(NOTIFICATION_ENABLED_KEY, "false");
      mockGetPermissions.mockResolvedValue({ status: "denied" });
      setItemSpy.mockClear();
      const renderer = await mount("granted");

      await act(async () => {
        theSwitch(renderer).props.onValueChange(true);
      });
      await flushEffects();

      expect(permissionAlerts()).toHaveLength(1);
      expect(reminderWrites()).toEqual([]);
      expect(theSwitch(renderer).props.value).toBe(false);
    });
  });
});
