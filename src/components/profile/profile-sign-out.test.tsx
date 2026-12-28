import React from "react";
import { Alert, Linking, Text } from "react-native";
import { act, type ReactTestRenderer } from "react-test-renderer";
import ProfileScreen from "@/app/schedule-toolbar/profile";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { ClerkAccountModal } from "@/components/profile/ClerkAccountModal";
import { clearAccountDeleted } from "@/lib/deleted-accounts";
import { NO_MAIL_APP_ALERT } from "@/lib/profile-actions";
import { flushEffects } from "@/test-support/async";
import { renderTree } from "@/test-support/render";

const mockCalls: string[] = [];
const mockSignOut = jest.fn();
const mockClearAuthCache = jest.fn();
const mockShowToast = jest.fn();
const mockRouter = {
  push: jest.fn(),
  replace: jest.fn(),
  back: jest.fn(),
  dismissTo: jest.fn((href: string) => mockCalls.push(`dismissTo ${href}`)),
};

jest.mock("@clerk/expo", () => ({
  useClerk: () => ({ signOut: mockSignOut }),
  useUser: () => ({ user: { id: "user_1", firstName: null, lastName: null } }),
}));
jest.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  usePathname: () => "/schedule-toolbar/profile",
  useRouter: () => mockRouter,
}));
jest.mock("expo-application", () => ({
  nativeApplicationVersion: "2.0.0",
  nativeBuildVersion: "42",
}));
jest.mock("expo-updates", () => ({ updateId: null }));
jest.mock("@/hooks/useScreenInsets", () => ({ useScreenHorizontalInsets: () => ({}) }));
jest.mock("@/lib/authCache", () => ({
  authCacheCleared: jest.requireActual<typeof import("effect/Effect")>("effect/Effect").promise(() => mockClearAuthCache()),
}));
jest.mock("@/lib/toast", () => ({
  showToast: (toast: unknown) => mockShowToast(toast),
}));
jest.mock("@/contexts/SubscriptionContext", () => ({
  useSubscription: () => ({ isSubscribed: false, subscriptionType: "free", isLoading: false }),
}));
jest.mock("@/contexts/SelectedMeetContext", () => ({
  useSelectedMeet: () => ({ selectedMeetSynced: null, availableMeetsRefreshed: null }),
}));
jest.mock("@/hooks/useAuthGuard", () => ({ useAuthGuard: () => ({ requireAuth: jest.fn() }) }));
const mockClearCache = jest.fn();
jest.mock("@/lib/database/clear-cache", () => ({
  ...jest.requireActual<typeof import("@/lib/database/clear-cache")>("@/lib/database/clear-cache"),
  cachedMeetDataCleared: () => jest.requireActual<typeof import("effect/Effect")>("effect/Effect").promise(() => mockClearCache()),
}));
const mockPresentCustomerCenter = jest.fn();
jest.mock("react-native-purchases-ui", () => ({
  __esModule: true,
  default: { presentCustomerCenter: () => mockPresentCustomerCenter() },
}));
jest.mock("@/components/profile/NotificationSettings", () => ({ NotificationSettings: () => null }));
jest.mock("@/components/profile/AutoUnsaveSetting", () => ({ AutoUnsaveSetting: () => null }));
jest.mock("@/components/profile/AndroidCalendarSetting", () => ({
  AndroidCalendarSetting: () => null,
}));
jest.mock("@/components/profile/ClerkAccountModal", () => ({ ClerkAccountModal: jest.fn(() => null) }));

async function mount(): Promise<ReactTestRenderer> {
  const renderer = renderTree(<ProfileScreen />);
  await flushEffects();
  return renderer;
}

function pressableFor(renderer: ReactTestRenderer, label: string) {
  const text = renderer.root
    .findAllByType(Text)
    .find((node) => node.props.children === label);
  if (!text) throw new Error(`No ${label}`);
  let node = text.parent;
  while (node && typeof node.props.onPress !== "function") node = node.parent;
  if (!node) throw new Error(`No pressable for ${label}`);
  return node;
}

describe("Profile Sign Out", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCalls.length = 0;
    mockSignOut.mockImplementation(async () => {
      mockCalls.push("signOut");
    });
    mockClearAuthCache.mockImplementation(async () => {
      mockCalls.push("clearAuthCache");
    });
  });

  it("signs out of Clerk once, then forgets the hint, then pops back to the tabs", async () => {
    let finishSignOut!: () => void;
    mockSignOut.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishSignOut = () => {
            mockCalls.push("signOut");
            resolve();
          };
        }),
    );
    const renderer = await mount();
    const button = pressableFor(renderer, "Sign Out");

    await act(async () => {
      void button.props.onPress();
      void button.props.onPress();
    });
    expect(mockSignOut).toHaveBeenCalledTimes(1);
    expect(renderer.root.findAllByType(Text).some((node) => node.props.children === "Sign Out")).toBe(false);

    await act(async () => {
      finishSignOut();
    });
    await flushEffects();

    expect(mockCalls).toEqual(["signOut", "clearAuthCache", "dismissTo /(tabs)/(index)"]);
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  it("leaves the profile when a bug stops the hint from being forgotten", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const bug = new Error("bug");
    mockClearAuthCache.mockRejectedValueOnce(bug);
    const renderer = await mount();
    await act(async () => pressableFor(renderer, "Sign Out").props.onPress());
    await flushEffects();
    expect(warn).toHaveBeenCalledWith("[Profile] Signed out, but the offline sign-in hint was not cleared", bug);
    expect(mockCalls).toEqual(["signOut", "dismissTo /(tabs)/(index)"]);
    expect(mockShowToast).not.toHaveBeenCalled();
  });

  it("says so when a bug stops it from leaving the profile", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    mockRouter.dismissTo.mockImplementationOnce(() => {
      throw new Error("bug");
    });
    const renderer = await mount();
    await act(async () => pressableFor(renderer, "Sign Out").props.onPress());
    await flushEffects();
    expect(mockShowToast).toHaveBeenCalledWith({ type: "error", message: "Failed to sign out. Please try again." });
    expect(pressableFor(renderer, "Sign Out")).toBeDefined();
  });

  it("keeps the hint and the screen when Clerk fails, and lets the user retry", async () => {
    mockSignOut.mockRejectedValueOnce(new Error("network"));
    jest.spyOn(console, "error").mockImplementation(() => {});
    const renderer = await mount();

    await act(async () => {
      await pressableFor(renderer, "Sign Out").props.onPress();
    });

    expect(mockClearAuthCache).not.toHaveBeenCalled();
    expect(mockRouter.dismissTo).not.toHaveBeenCalled();
    expect(mockShowToast).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error", message: "Failed to sign out. Please try again." }),
    );

    await act(async () => {
      await pressableFor(renderer, "Sign Out").props.onPress();
    });
    expect(mockSignOut).toHaveBeenCalledTimes(2);
    expect(mockRouter.dismissTo).toHaveBeenCalledWith("/(tabs)/(index)");
  });
});

describe("Profile Submit Feedback", () => {
  it("says where to write when no mail app takes the link", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const noHandler = new Error("no handler");
    const openURL = jest.spyOn(Linking, "openURL").mockRejectedValue(noHandler);
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    const renderer = await mount();

    await act(async () => {
      pressableFor(renderer, "Submit Feedback").props.onPress();
    });
    await flushEffects();

    const url = String(openURL.mock.calls[0]?.[0]);
    expect(url).toMatch(/^mailto:/);
    expect(decodeURIComponent(url)).toContain("App Version: 2.0.0 (42)");
    expect(decodeURIComponent(url)).not.toContain("null null");
    expect(alert).toHaveBeenCalledWith(NO_MAIL_APP_ALERT.title, NO_MAIL_APP_ALERT.message);
    expect(warn).toHaveBeenCalledWith("[Profile] Could not open the feedback email", noHandler);
  });
});

describe("Profile Submit a Meet", () => {
  it("opens the form for sending a meet MeetCal does not cover", async () => {
    const renderer = await mount();
    mockRouter.push.mockClear();

    await act(async () => {
      pressableFor(renderer, "Submit a Meet").props.onPress();
    });

    expect(mockRouter.push).toHaveBeenCalledWith("/schedule-toolbar/submit-meet");
  });
});

describe("Profile Clear Cache", () => {
  async function confirmClear(renderer: ReactTestRenderer) {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    await act(async () => pressableFor(renderer, "Clear Cache").props.onPress());
    const clear = alert.mock.lastCall?.[2]?.find(({ style }) => style === "destructive");
    await act(async () => clear?.onPress?.());
    await flushEffects();
  }

  beforeEach(() => {
    mockShowToast.mockReset();
    mockClearCache.mockReset();
  });

  it("says how the clear ended", async () => {
    mockClearCache.mockResolvedValue({ status: "offline" });
    await confirmClear(await mount());
    expect(mockShowToast).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("You are offline") }));
  });

  it("says the clear failed, and can be tried again", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const failure = new Error("disk");
    mockClearCache.mockRejectedValueOnce(failure).mockResolvedValue({ status: "cleared" });
    const renderer = await mount();
    await confirmClear(renderer);
    expect(error).toHaveBeenCalledWith("Error clearing cache:", failure);
    expect(mockShowToast).toHaveBeenCalledWith({ type: "error", message: "Failed to clear cache. Please try again." });
    await confirmClear(renderer);
    expect(mockShowToast).toHaveBeenLastCalledWith(expect.objectContaining({ type: "success" }));
  });
});

describe("Profile Clear Cache tapped twice", () => {
  it("clears once", async () => {
    mockClearCache.mockReset().mockReturnValue(new Promise(() => {}));
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    const renderer = await mount();
    const row = pressableFor(renderer, "Clear Cache");
    await act(async () => row.props.onPress());
    await act(async () => alert.mock.lastCall?.[2]?.[1]?.onPress?.());
    await act(async () => row.props.onPress());
    await act(async () => alert.mock.lastCall?.[2]?.[1]?.onPress?.());
    await flushEffects();
    expect(mockClearCache).toHaveBeenCalledTimes(1);
  });
});

describe("Profile Customer Support", () => {
  it("says when Customer Center cannot open", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    mockPresentCustomerCenter.mockRejectedValue(new Error("not configured"));
    const renderer = await mount();
    await act(async () => pressableFor(renderer, "Customer Support").props.onPress());
    await flushEffects();
    expect(mockShowToast).toHaveBeenCalledWith({ type: "error", message: "Unable to open Customer Center. Please try again later." });
  });
});

describe("signing out in the account sheet", () => {
  it.each(["is cleared", "cannot be cleared"])("forgets the sign-in and returns to the tabs when the account's device data %s", async (data) => {
    mockCalls.length = 0;
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    await AsyncStorage.setItem("@saved_sessions_user_1", "[]");
    const disk = new Error("disk");
    const removal = jest.spyOn(AsyncStorage, "removeMany");
    if (data === "cannot be cleared") removal.mockRejectedValueOnce(disk);
    mockClearAuthCache.mockImplementation(async () => {
      mockCalls.push(`clearAuthCache, sessions ${await AsyncStorage.getItem("@saved_sessions_user_1")}`);
    });
    const renderer = await mount();
    await act(async () => pressableFor(renderer, "Edit Profile").props.onPress());
    await act(async () => jest.mocked(ClerkAccountModal).mock.lastCall?.[0].onSignedOut());
    await flushEffects();
    const cleared = data === "is cleared";
    expect(mockCalls).toEqual([`clearAuthCache, sessions ${cleared ? "null" : "[]"}`, "dismissTo /(tabs)/(index)"]);
    if (!cleared) expect(error).toHaveBeenCalledWith("Error clearing the deleted account's data:", disk);
    clearAccountDeleted("user_1");
    removal.mockRestore();
  });

  it("returns to the tabs and reports a bug while the sign-in is forgotten", async () => {
    mockCalls.length = 0;
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const bug = new Error("bug");
    mockClearAuthCache.mockRejectedValueOnce(bug);
    const renderer = await mount();
    await act(async () => pressableFor(renderer, "Edit Profile").props.onPress());
    await act(async () => jest.mocked(ClerkAccountModal).mock.lastCall?.[0].onSignedOut());
    await flushEffects();
    expect(mockCalls).toEqual(["dismissTo /(tabs)/(index)"]);
    expect(error).toHaveBeenCalledWith("Error leaving the account sheet:", bug);
    clearAccountDeleted("user_1");
  });
});
