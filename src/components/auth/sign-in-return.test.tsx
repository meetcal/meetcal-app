import React from "react";
import { act, type ReactTestRenderer } from "react-test-renderer";
import AuthRoutesLayout from "@/app/(auth)/_layout";
import { setItemAsync } from "expo-secure-store";
import { authSignedOut } from "@/lib/authCache";
import { cacheAuthState, clearAuthCache } from "@/test-support/promised-auth";
import { deviceAgeKnown } from "@/lib/known-age";
import { forgetKnownAge } from "@/test-support/known-age";
import { ACCOUNT_AGE_TITLE, OPEN_TO_EVERYONE } from "@/lib/under-13-copy";
import { watchNetworkStatus } from "@/lib/networkUtils";
import {
  confirmRevenueCatIdentity,
  forgetRevenueCatIdentity,
  policyAgreementKnown,
  resetPremiumIntentState,
} from "@/lib/premium-intent";
import { flushEffects } from "@/test-support/async";
import { renderTree } from "@/test-support/render";

const mockSecureStore = new Map<string, string>();
jest.mock("expo-secure-store", () => ({
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockSecureStore.set(key, value);
  }),
  getItemAsync: jest.fn(async (key: string) => mockSecureStore.get(key) ?? null),
  deleteItemAsync: jest.fn(async (key: string) => {
    mockSecureStore.delete(key);
  }),
}));

const mockAuth = { isLoaded: true, isSignedIn: false, userId: null as string | null };
jest.mock("@clerk/expo", () => ({
  useAuth: () => mockAuth,
  useUser: () => ({ user: null, isLoaded: true }),
}));
jest.mock("@clerk/expo/native-components", () => ({ AuthView: () => null }));

jest.mock("@/lib/networkUtils", () => jest.requireActual("@/test-support/mocked-network"));

const mockRouter = {
  dismissTo: jest.fn(),
  replace: jest.fn(),
  back: jest.fn(),
  canGoBack: jest.fn(() => false),
  push: jest.fn(),
};
let mockParams: { from?: string; feature?: string } = {};
const mockRedirects: unknown[] = [];
jest.mock("expo-router", () => ({
  get router() {
    return mockRouter;
  },
  useRouter: () => mockRouter,
  useLocalSearchParams: () => mockParams,
  Stack: function MockStack() {
    const { default: SignIn } = jest.requireActual<typeof import("@/app/(auth)/sign-in")>(
      "@/app/(auth)/sign-in",
    );
    return <SignIn />;
  },
  useFocusEffect: (effect: () => void) => {
    const { useEffect } = jest.requireActual<typeof import("react")>("react");
    useEffect(effect, [effect]);
  },
  Redirect: ({ href }: { href: unknown }) => {
    mockRedirects.push(href);
    return null;
  },
}));

const AUTH_CACHE_KEY = "auth_state_cache";

async function mountLayout(): Promise<ReactTestRenderer> {
  const renderer = renderTree(<AuthRoutesLayout />);
  await flushEffects();
  return renderer;
}

async function signIn(renderer: ReactTestRenderer): Promise<void> {
  mockAuth.isSignedIn = true;
  mockAuth.userId = "user_1";
  await act(async () => {
    renderer.update(<AuthRoutesLayout />);
  });
  await flushEffects();
}

describe("sign-in return path", () => {
  beforeEach(async () => {
    await clearAuthCache();
    resetPremiumIntentState();
    forgetKnownAge();
    policyAgreementKnown("user_1", false);
    jest.clearAllMocks();
    jest.spyOn(console, "log").mockImplementation(() => {});
    mockSecureStore.clear();
    mockRedirects.length = 0;
    mockParams = {};
    mockAuth.isLoaded = true;
    mockAuth.isSignedIn = false;
    mockAuth.userId = null;
    mockRouter.canGoBack.mockReturnValue(false);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("returns to `from` and caches the sign-in after Clerk flips to signed in", async () => {
    mockParams = { from: "/schedule-toolbar/profile", feature: "profile" };
    const renderer = await mountLayout();
    expect(mockRedirects).toEqual([]);

    await signIn(renderer);

    expect(mockRedirects).toEqual([]);
    expect(mockRouter.dismissTo).toHaveBeenCalledTimes(1);
    expect(mockRouter.dismissTo).toHaveBeenCalledWith("/schedule-toolbar/profile");
    expect(mockRouter.replace).not.toHaveBeenCalled();
    expect(JSON.parse(mockSecureStore.get(AUTH_CACHE_KEY) ?? "null")).toMatchObject({
      isSignedIn: true,
      userId: "user_1",
    });
  });

  it("returns to `from` and reports a bug while the sign-in is cached", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const bug = new Error("bug");
    mockParams = { from: "/schedule-toolbar/profile", feature: "profile" };
    const renderer = await mountLayout();
    const stop = authSignedOut.subscribe(() => {
      throw bug;
    });
    await signIn(renderer);
    stop();
    expect(mockRouter.dismissTo).toHaveBeenCalledWith("/schedule-toolbar/profile");
    expect(error).toHaveBeenCalledWith("Error finishing the sign-in:", bug);
  });

  describe("premium intent", () => {
    const paywallPushes = () =>
      mockRouter.push.mock.calls.filter(([href]) =>
        JSON.stringify(href).includes("/shared-screens/paywall"),
      );

    it("opens the paywall for a free user only after RevenueCat confirms the new user", async () => {
      mockParams = { from: "/shared-screens/schedule-details", feature: "attempt-estimator" };
      const renderer = await mountLayout();

      await signIn(renderer);

      expect(mockRouter.dismissTo).toHaveBeenCalledWith("/shared-screens/schedule-details");
      expect(paywallPushes()).toEqual([]);
      expect(confirmRevenueCatIdentity("user_1", false)).toEqual({
        from: "/shared-screens/schedule-details",
        feature: "attempt-estimator",
      });
    });

    it("pushes the paywall on top of `from` when logIn already resolved as free", async () => {
      confirmRevenueCatIdentity("user_1", false);
      mockParams = { from: "/shared-screens/schedule-details", feature: "qualifying-totals" };
      const renderer = await mountLayout();

      await signIn(renderer);

      expect(mockRouter.dismissTo).toHaveBeenCalledWith("/shared-screens/schedule-details");
      expect(paywallPushes()).toEqual([
        [
          {
            pathname: "/shared-screens/paywall",
            params: { from: "/shared-screens/schedule-details", feature: "qualifying-totals" },
          },
        ],
      ]);
    });

    it("never opens the paywall from the pre-logIn anonymous 'free' entitlement", async () => {
      confirmRevenueCatIdentity("$RCAnonymousID:abc", false);
      mockParams = { from: "/(tabs)/(start-list)", feature: "sort-athletes" };
      const renderer = await mountLayout();

      await signIn(renderer);
      forgetRevenueCatIdentity();

      expect(paywallPushes()).toEqual([]);
    });

    it("from an Info tab link, lands on the tapped screen and leaves the paywall to its gate", async () => {
      confirmRevenueCatIdentity("user_1", false);
      mockParams = { from: "/comp-data/new-qualifying-totals", feature: "info-qualifying-totals" };
      const renderer = await mountLayout();

      await signIn(renderer);

      expect(mockRouter.dismissTo).toHaveBeenCalledWith("/comp-data/new-qualifying-totals");
      expect(paywallPushes()).toEqual([]);
    });
  });

  it.each(["https://evil.example/phish", "//evil.example", undefined])(
    "falls back to the default tab for from=%s",
    async (from) => {
      mockParams = { from };
      const renderer = await mountLayout();

      await signIn(renderer);

      expect(mockRouter.replace).toHaveBeenCalledWith("/(tabs)/(index)");
      expect(mockRouter.dismissTo).not.toHaveBeenCalled();
    },
  );

  it("goes back when `from` is missing and there is a screen underneath", async () => {
    mockRouter.canGoBack.mockReturnValue(true);
    const renderer = await mountLayout();

    await signIn(renderer);

    expect(mockRouter.back).toHaveBeenCalledTimes(1);
    expect(mockRouter.dismissTo).not.toHaveBeenCalled();
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  it("stays on sign-in offline when the keychain could not persist sign-out", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    await cacheAuthState(true, "user_1");
    jest.mocked(setItemAsync).mockRejectedValueOnce(new Error("locked"));
    await cacheAuthState(false);
    expect(JSON.parse(mockSecureStore.get(AUTH_CACHE_KEY) ?? "null")).toMatchObject({ isSignedIn: true });
    jest.mocked(watchNetworkStatus).mockImplementationOnce((report) => {
      report(false);
      return () => {};
    });
    const layout = await mountLayout();
    expect(mockRouter.dismissTo).not.toHaveBeenCalled();
    expect(mockRouter.replace).not.toHaveBeenCalled();
    act(() => layout.unmount());
  });

  it("offers a child under 13 the way back instead of an account", async () => {
    deviceAgeKnown("under13");
    mockParams = { from: "/(tabs)/(start-list)" };
    const { root } = await mountLayout();
    const shown = JSON.stringify(root.findAll((node) => typeof node.props.children === "string").map((node) => node.props.children));
    expect(shown).toContain(ACCOUNT_AGE_TITLE);
    expect(shown).toContain(OPEN_TO_EVERYONE);
    expect(root.findAllByProps({ mode: "signInOrUp" })).toEqual([]);
    const { onActionPress } = root.findAll((node) => node.props.actionLabel === "Go Back")[0]?.props ?? {};
    act(() => void onActionPress());
    expect(mockRouter.dismissTo).toHaveBeenCalledWith("/(tabs)/(start-list)");
  });

  it("still redirects a user who arrives already signed in", async () => {
    mockAuth.isSignedIn = true;
    mockAuth.userId = "user_1";

    await mountLayout();

    expect(mockRouter.dismissTo).toHaveBeenCalledWith("/(tabs)/(index)");
    expect(mockRouter.replace).not.toHaveBeenCalled();
    expect(mockRedirects).toEqual([]);
  });
});
