import { mockIsNetworkAvailable, onNetworkResolved } from "@/test-support/mocked-network";
import React from "react";
import { setItemAsync } from "expo-secure-store";
import { Alert, AppState } from "react-native";
import { act, create } from "react-test-renderer";
import { useAuthGuard } from "@/hooks/useAuthGuard";
import { useVerifiedAuthCache } from "@/hooks/useVerifiedAuthCache";
import { useUser } from "@clerk/expo";
import { useRouter } from "expo-router";
import { clearAuthCache, getCachedAuthState } from "@/lib/authCache";
import { showToast } from "@/lib/toast";
import { deferred, flushEffects } from "@/test-support/async";

jest.mock("@clerk/expo", () => ({
  useUser: jest.fn(),
}));

jest.mock("expo-router", () => ({
  useRouter: jest.fn(),
}));

jest.mock("@/lib/authCache", () => ({
  ...jest.requireActual("@/lib/authCache"),
  ...jest.requireActual<typeof import("@/test-support/mocked-auth-hint")>("@/test-support/mocked-auth-hint").mockedAuthHint(),
}));

jest.mock("expo-secure-store", () => ({
  setItemAsync: jest.fn(async () => undefined),
  deleteItemAsync: jest.fn(async () => undefined),
}));

jest.mock("@/lib/networkUtils", () => jest.requireActual("@/test-support/mocked-network"));

jest.mock("@/lib/toast", () => ({ showToast: jest.fn() }));
const mockShowToast = showToast as jest.MockedFunction<typeof showToast>;

const mockUseUser = useUser as jest.MockedFunction<typeof useUser>;
const mockUseRouter = useRouter as jest.MockedFunction<typeof useRouter>;
const mockGetCachedAuthState = getCachedAuthState as jest.MockedFunction<
  typeof getCachedAuthState
>;
const mockWrite = jest.mocked(setItemAsync);

function writtenAuthState(): unknown {
  expect(mockWrite).toHaveBeenCalledTimes(1);
  const [call] = mockWrite.mock.calls;
  if (!call) throw new Error("No sign-in state written");
  expect(call[0]).toBe("auth_state_cache");
  return JSON.parse(call[1]);
}

describe("useAuthGuard offline behavior", () => {
  const push = jest.fn();
  let captured: ReturnType<typeof useAuthGuard> | null = null;
  let alertSpy: jest.SpyInstance;

  function Harness() {
    captured = useAuthGuard();
    return null;
  }

  beforeEach(async () => {
    await clearAuthCache();
    captured = null;
    push.mockReset();
    jest.clearAllMocks();
    mockUseRouter.mockReturnValue({ push } as any);
    alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
  });

  afterEach(() => {
    alertSpy.mockRestore();
  });

  it("cancels persistence if the signed-in guard is gone before the network resolves", async () => {
    mockUseUser.mockReturnValue({ user: { id: "old" }, isLoaded: true } as ReturnType<typeof useUser>);
    mockGetCachedAuthState.mockResolvedValue(null);
    const connectivity = deferred<boolean>();
    mockIsNetworkAvailable.mockReturnValue(connectivity.promise);
    let tree!: ReturnType<typeof create>;
    await act(async () => { tree = create(<Harness />); });
    expect(mockIsNetworkAvailable).toHaveBeenCalledTimes(1);
    await act(async () => tree.unmount());
    await act(async () => connectivity.resolve(true));
    expect(mockWrite).not.toHaveBeenCalled();
  });

  it("authenticates from cache while offline when Clerk is not loaded", async () => {
    mockUseUser.mockReturnValue({ user: null, isLoaded: false } as any);
    mockGetCachedAuthState.mockResolvedValue({
      isSignedIn: true,
      timestamp: Date.now(),
    });
    mockIsNetworkAvailable.mockResolvedValue(false);

    await act(async () => {
      create(<Harness />);
    });
    await flushEffects();

    const result = captured?.requireAuth({
      feature: "athlete-results",
      returnPath: "/shared-screens/schedule-details",
    });

    expect(result).toBe(true);
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("returns true when Clerk user exists", async () => {
    mockUseUser.mockReturnValue({ user: { id: "123" }, isLoaded: true } as any);
    mockGetCachedAuthState.mockResolvedValue(null);
    mockIsNetworkAvailable.mockResolvedValue(true);

    await act(async () => {
      create(<Harness />);
    });
    await flushEffects();

    const result = captured?.requireAuth({
      feature: "athlete-results",
    });

    expect(result).toBe(true);
    expect(alertSpy).not.toHaveBeenCalled();
    expect(writtenAuthState()).toMatchObject({ isSignedIn: true, userId: "123" });
  });

  it("prompts sign in when Clerk is loaded and online, even with a cached sign-in", async () => {
    mockUseUser.mockReturnValue({ user: null, isLoaded: true } as any);
    mockGetCachedAuthState.mockResolvedValue({
      isSignedIn: true,
      timestamp: Date.now(),
      userId: "123",
    });
    mockIsNetworkAvailable.mockResolvedValue(true);

    await act(async () => {
      create(<Harness />);
    });
    await flushEffects();

    const result = captured?.requireAuth({ feature: "saved-sessions" });

    expect(result).toBe(false);
    expect(alertSpy).toHaveBeenCalledTimes(1);
  });

  it("prompts sign in when unauthenticated and no cache", async () => {
    mockUseUser.mockReturnValue({ user: null, isLoaded: true } as any);
    mockGetCachedAuthState.mockResolvedValue(null);
    mockIsNetworkAvailable.mockResolvedValue(true);

    await act(async () => {
      create(<Harness />);
    });
    await flushEffects();

    const result = captured?.requireAuth({
      feature: "attempt-estimator",
      returnPath: "/shared-screens/schedule-details",
    });

    expect(result).toBe(false);
    expect(alertSpy).toHaveBeenCalledTimes(1);
  });
  it("fails closed when the SecureStore read throws", async () => {
    mockUseUser.mockReturnValue({ user: null, isLoaded: true } as any);
    mockGetCachedAuthState.mockRejectedValue(new Error("keychain unavailable"));
    mockIsNetworkAvailable.mockResolvedValue(true);

    await act(async () => {
      create(<Harness />);
    });
    await flushEffects();

    expect(captured?.requireAuth({ feature: "saved-sessions" })).toBe(false);
    expect(alertSpy).toHaveBeenCalledTimes(1);
  });

  it.each([false, null])("does not overwrite a cached sign-in when Clerk answers without confirmed connectivity (%s)", async (status) => {
    mockUseUser.mockReturnValue({ user: null, isLoaded: true } as any);
    mockGetCachedAuthState.mockResolvedValue({
      isSignedIn: true,
      timestamp: Date.now(),
      userId: "123",
    });
    mockIsNetworkAvailable.mockResolvedValue(status);

    await act(async () => {
      create(<Harness />);
    });
    await flushEffects();

    expect(captured?.requireAuth({ feature: "saved-sessions" })).toBe(status === false);
    expect(mockWrite).not.toHaveBeenCalled();
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("records a verified sign-out when Clerk is loaded, online and has no user", async () => {
    mockUseUser.mockReturnValue({ user: null, isLoaded: true } as any);
    mockGetCachedAuthState.mockResolvedValue(null);
    mockIsNetworkAvailable.mockResolvedValue(true);

    await act(async () => {
      create(<Harness />);
    });
    await flushEffects();

    expect(writtenAuthState()).toMatchObject({ isSignedIn: false });
  });

  it("rechecks a cached sign-in as soon as the first confirmed connection arrives", async () => {
    mockUseUser.mockReturnValue({ user: null, isLoaded: true } as ReturnType<typeof useUser>);
    mockGetCachedAuthState.mockResolvedValue({ isSignedIn: true, timestamp: Date.now(), userId: "old" });
    mockIsNetworkAvailable.mockResolvedValueOnce(null).mockResolvedValue(true);
    const stop = jest.fn();
    onNetworkResolved.mockReturnValueOnce(stop);
    let tree!: ReturnType<typeof create>;
    await act(async () => { tree = create(<Harness />); });
    expect(captured?.authState).toBeNull();
    expect(mockWrite).not.toHaveBeenCalled();
    const confirm = onNetworkResolved.mock.calls[0]?.[0];
    if (!confirm) throw new Error("Missing connection listener");
    await act(async () => confirm());
    expect(captured?.authState).toBe(false);
    expect(writtenAuthState()).toMatchObject({ isSignedIn: false });
    expect(stop).toHaveBeenCalledTimes(1);
    await act(async () => tree.unmount());
  });

  it("stops using offline permission while a new connection is being checked", async () => {
    mockUseUser.mockReturnValue({ user: null, isLoaded: true } as ReturnType<typeof useUser>);
    mockGetCachedAuthState.mockResolvedValue({ isSignedIn: true, timestamp: Date.now(), userId: "cached" });
    const checking = deferred<null>();
    mockIsNetworkAvailable.mockResolvedValueOnce(false).mockReturnValueOnce(checking.promise);
    let tree!: ReturnType<typeof create>;
    await act(async () => { tree = create(<Harness />); });
    expect(captured?.authState).toBe(true);
    const retry = onNetworkResolved.mock.calls[0]?.[0];
    if (!retry) throw new Error("Missing connection listener");
    await act(async () => retry());
    expect(captured?.authState).toBeNull();
    await act(async () => checking.resolve(null));
    expect(captured?.authState).toBeNull();
    expect(mockWrite).not.toHaveBeenCalled();
    await act(async () => tree.unmount());
  });

  it("sends the Sign In button to the typed sign-in route with the return path", async () => {
    mockUseUser.mockReturnValue({ user: null, isLoaded: true } as any);
    mockGetCachedAuthState.mockResolvedValue(null);
    mockIsNetworkAvailable.mockResolvedValue(true);

    await act(async () => {
      create(<Harness />);
    });
    await flushEffects();

    captured?.requireAuth({
      feature: "attempt-estimator",
      message: "Sign in to estimate attempts.",
      returnPath: "/shared-screens/schedule-details",
    });
    captured?.requireAuth({ feature: "saved-sessions" });

    const [title, message, buttons] = alertSpy.mock.calls[0];
    expect(title).toBe("Sign In Required");
    expect(message).toBe("Sign in to estimate attempts.");
    const signIn = (buttons as { text: string; onPress?: () => void }[]).find(
      (button) => button.text === "Sign In",
    );
    signIn?.onPress?.();
    expect(push).toHaveBeenCalledWith({
      pathname: "/(auth)/sign-in",
      params: { from: "/shared-screens/schedule-details", feature: "attempt-estimator" },
    });

    const [, defaultMessage, defaultButtons] = alertSpy.mock.calls[1];
    expect(defaultMessage).toBe("You need to sign in to use this feature.");
    (defaultButtons as { text: string; onPress?: () => void }[])
      .find((button) => button.text === "Sign In")
      ?.onPress?.();
    expect(push).toHaveBeenLastCalledWith({
      pathname: "/(auth)/sign-in",
      params: { from: "/(tabs)", feature: "saved-sessions" },
    });
  });

  describe("when sign-in cannot be decided", () => {
    it("offline with no cached sign-in, says to connect instead of doing nothing", async () => {
      mockUseUser.mockReturnValue({ user: null, isLoaded: false } as any);
      mockGetCachedAuthState.mockResolvedValue(null);
      mockIsNetworkAvailable.mockResolvedValue(false);

      await act(async () => {
        create(<Harness />);
      });
      await flushEffects();

      expect(captured?.authState).toBeNull();
      expect(captured?.requireAuth({ feature: "save-session" })).toBe(false);
      expect(alertSpy).not.toHaveBeenCalled();
      expect(push).not.toHaveBeenCalled();
      expect(mockShowToast).toHaveBeenCalledWith({
        type: "info",
        message: "You're offline. Connect to the internet to sign in.",
      });
    });

    it("online while Clerk is still loading, says to try again in a moment", async () => {
      mockUseUser.mockReturnValue({ user: null, isLoaded: false } as any);
      mockGetCachedAuthState.mockResolvedValue(null);
      mockIsNetworkAvailable.mockResolvedValue(true);

      await act(async () => {
        create(<Harness />);
      });
      await flushEffects();

      expect(captured?.requireAuth({ feature: "save-session" })).toBe(false);
      expect(mockShowToast).toHaveBeenCalledWith({
        type: "info",
        message: "Still checking your sign-in. Try again in a moment.",
      });
    });

    it("does not toast when the guard can answer", async () => {
      mockUseUser.mockReturnValue({ user: { id: "123" }, isLoaded: true } as any);
      mockGetCachedAuthState.mockResolvedValue(null);
      mockIsNetworkAvailable.mockResolvedValue(true);

      await act(async () => {
        create(<Harness />);
      });
      await flushEffects();

      expect(captured?.authState).toBe(true);
      expect(captured?.requireAuth({ feature: "save-session" })).toBe(true);
      expect(mockShowToast).not.toHaveBeenCalled();
    });
  });
});

describe("verified offline sign-in at app startup", () => {
  function Startup() {
    useVerifiedAuthCache();
    return null;
  }

  beforeEach(async () => {
    await clearAuthCache();
    jest.clearAllMocks();
    mockIsNetworkAvailable.mockReset();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("drops an unfinished foreground probe when Clerk signs out without mounting an auth guard", async () => {
    const remove = jest.fn();
    const listen = jest.spyOn(AppState, "addEventListener").mockReturnValue({ remove });
    mockUseUser.mockReturnValue({ isLoaded: true, user: { id: "previous" } } as ReturnType<typeof useUser>);
    const probe = deferred<boolean>();
    mockIsNetworkAvailable.mockResolvedValueOnce(false).mockReturnValueOnce(probe.promise);
    let tree!: ReturnType<typeof create>;
    await act(async () => { tree = create(<Startup />); });
    const onState = listen.mock.calls[0]?.[1];
    if (!onState) throw new Error("Missing app state listener");
    await act(async () => { onState("background"); });
    expect(mockIsNetworkAvailable).toHaveBeenCalledTimes(1);
    await act(async () => { onState("active"); });
    expect(mockIsNetworkAvailable).toHaveBeenCalledTimes(2);
    mockUseUser.mockReturnValue({ isLoaded: true, user: null } as ReturnType<typeof useUser>);
    await act(async () => tree.update(<Startup />));
    expect(remove).toHaveBeenCalledTimes(1);
    await act(async () => probe.resolve(true));
    expect(mockWrite).not.toHaveBeenCalled();
    await act(async () => tree.unmount());
  });

  it("waits for a confirmed connection before replacing the cached account after an inconclusive check", async () => {
    mockUseUser.mockReturnValue({ isLoaded: true, user: { id: "current" } } as ReturnType<typeof useUser>);
    mockIsNetworkAvailable.mockResolvedValueOnce(null).mockResolvedValue(true);
    let tree!: ReturnType<typeof create>;
    await act(async () => { tree = create(<Startup />); });
    expect(mockIsNetworkAvailable).toHaveBeenCalledTimes(1);
    expect(mockWrite).not.toHaveBeenCalled();
    const confirm = onNetworkResolved.mock.calls[0]?.[0];
    if (!confirm) throw new Error("Missing connection listener");
    await act(async () => confirm());
    expect(writtenAuthState()).toMatchObject({ isSignedIn: true, userId: "current" });
    await act(async () => tree.unmount());
  });

  it("stores the verified account once Clerk finishes loading and the device is online", async () => {
    mockUseUser.mockReturnValue({ isLoaded: false, user: undefined } as ReturnType<typeof useUser>);
    mockIsNetworkAvailable.mockResolvedValue(true);
    let tree!: ReturnType<typeof create>;
    await act(async () => { tree = create(<Startup />); });
    expect(mockIsNetworkAvailable).not.toHaveBeenCalled();
    mockUseUser.mockReturnValue({ isLoaded: true, user: { id: "current" } } as ReturnType<typeof useUser>);
    await act(async () => tree.update(<Startup />));
    expect(writtenAuthState()).toMatchObject({ isSignedIn: true, userId: "current" });
    await act(async () => tree.unmount());
  });
});
