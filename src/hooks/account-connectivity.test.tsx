import { cacheAuthState, clearAuthCache, getCachedAuthState } from "@/test-support/promised-auth";
import { fetch as getNetworkState, refresh, type NetInfoState } from "@react-native-community/netinfo";
import React from "react";
import { AppState } from "react-native";
import { act, create } from "react-test-renderer";

import { useStorageUser } from "@/hooks/saved-sessions/useStorageUser";
import { useAuthGuard } from "@/hooks/useAuthGuard";
import { useVerifiedAuthCache } from "@/hooks/useVerifiedAuthCache";
import { setApiTransportForTests } from "@/test-support/promised-transport";
import { authCacheCleared } from "@/lib/authCache";
import { deviceAgeKnown } from "@/lib/known-age";
import { signedOutThenHintForgotten } from "@/lib/profile-actions";
import { deleteItemAsync, getItemAsync, setItemAsync } from "expo-secure-store";
import { promised } from "@/test-support/promising";
import { networkAvailable, networkObserved } from "@/lib/networkUtils";
import { deferred, flushEffects } from "@/test-support/async";
import { setConnected } from "@/test-support/network";

jest.mock("react-native", () => ({ AppState: { addEventListener: jest.fn(() => ({ remove: jest.fn() })) } }));
let mockAccount: string | null = null;
let mockLoaded = true;
jest.mock("@clerk/expo", () => ({ useUser: () => ({ isLoaded: mockLoaded, user: mockAccount ? { id: mockAccount } : null }) }));
jest.mock("expo-router", () => ({ useRouter: () => ({}) }));
jest.mock("@/lib/toast", () => ({ showToast: jest.fn() }));
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(),
  setItemAsync: jest.fn(async () => undefined),
  deleteItemAsync: jest.fn(async () => undefined),
}));

const storedAccount = () => JSON.stringify({ isSignedIn: true, userId: "cached", timestamp: Date.now() });

let guard: ReturnType<typeof useAuthGuard>;
let owner: ReturnType<typeof useStorageUser>;
let tree: ReturnType<typeof create>;

function Account() {
  guard = useAuthGuard();
  owner = useStorageUser(mockAccount ?? undefined, mockLoaded);
  return null;
}

beforeEach(async () => {
  mockAccount = null;
  mockLoaded = true;
  jest.mocked(setItemAsync).mockResolvedValue(undefined);
  jest.spyOn(console, "error").mockImplementation(() => {});
  await cacheAuthState(true, "cached");
  jest.mocked(getItemAsync).mockImplementation(async () => storedAccount());
});

async function startOffline() {
  setConnected(false);
  await act(async () => { tree = create(<Account />); });
  expect(guard.authState).toBe(true);
  expect(owner.canEdit).toBe(true);
}

afterEach(async () => {
  await act(async () => tree.unmount());
  deviceAgeKnown(null);
  setApiTransportForTests(null);
  jest.restoreAllMocks();
});

it("keeps public browsing signed out instead of opening a child's cached offline account", async () => {
  mockLoaded = false;
  await startOffline();
  await act(async () => deviceAgeKnown("under13"));
  expect(guard.authState).toBe(false);
  expect(owner).toMatchObject({ canEdit: false, storageUserId: null, isSignedOut: true });
});

function expectReadOnly() {
  expect(guard.authState).toBeNull();
  expect(guard.readAuthState).toBe(true);
  expect(owner).toMatchObject({ canEdit: false, storageUserId: "cached", isSignedOut: false });
}

it("records a sign-out observed by saved sessions before the first guard opens offline", async () => {
  function Startup() {
    useVerifiedAuthCache();
    owner = useStorageUser(undefined, mockLoaded);
    return null;
  }
  jest.mocked(setItemAsync).mockClear().mockImplementation(async (_key, value) => {
    jest.mocked(getItemAsync).mockResolvedValue(value);
  });
  setConnected(true);
  setApiTransportForTests(async () => 1);
  await act(async () => { tree = create(<Startup />); });
  await flushEffects();
  expect(owner.isSignedOut).toBe(true);
  expect(setItemAsync).toHaveBeenCalledTimes(1);
  expect(await getCachedAuthState()).toMatchObject({ isSignedIn: false });
  await act(async () => {
    setConnected(false);
    tree.update(<Account />);
  });
  expect(guard.authState).toBe(false);
  expect(owner).toMatchObject({ storageUserId: null, canEdit: false, isSignedOut: true });
});

it("shares the recovered account when a new screen reads the unlocked keychain offline", async () => {
  function Saved() {
    owner = useStorageUser(undefined, true);
    return null;
  }
  function Guard() {
    guard = useAuthGuard();
    return null;
  }
  function Screens({ open }: { open: boolean }) {
    return <><Saved />{open && <Guard />}</>;
  }
  setConnected(false);
  jest.mocked(getItemAsync).mockRejectedValue(new Error("locked"));
  await act(async () => { tree = create(<Screens open={false} />); });
  expect(owner).toMatchObject({ storageUserId: null, canEdit: false });
  jest.mocked(getItemAsync).mockResolvedValue(storedAccount());
  await act(async () => tree.update(<Screens open />));
  expect(guard.authState).toBe(true);
  expect(owner).toMatchObject({ storageUserId: "cached", canEdit: true });
});

it("switches mounted offline readers when two screens cache the same new owner", async () => {
  await startOffline();
  const oldAction = guard.requireAuth;
  jest.mocked(setItemAsync).mockImplementation(async (_key, value) => {
    jest.mocked(getItemAsync).mockResolvedValue(value);
  });
  await act(async () => {
    await Promise.all([cacheAuthState(true, "replacement"), cacheAuthState(true, "replacement")]);
  });
  expect(guard.ownerId).toBe("replacement");
  expect(owner).toMatchObject({ storageUserId: "replacement", canEdit: true });
  expect(oldAction({ feature: "saved" })).toBe(false);
});

it("revokes a mounted owner's rights when a replacement cannot be written", async () => {
  await startOffline();
  const beforeSwitch = guard.requireAuth;
  jest.mocked(setItemAsync).mockRejectedValueOnce(new Error("locked"));
  await act(async () => cacheAuthState(true, "replacement"));
  expect(owner).toMatchObject({ storageUserId: null, canEdit: false });
  expect(beforeSwitch({ feature: "saved" })).toBe(false);
  await act(async () => { tree.update(<Account key="remount" />); });
  expect(owner).toMatchObject({ storageUserId: null, canEdit: false });
  expect(guard.authState).toBe(false);
});

it("makes existing offline screens read-only when another screen encounters a locked keychain", async () => {
  function OtherGuard() {
    useAuthGuard();
    return null;
  }
  function Screens({ open }: { open: boolean }) {
    return <><Account />{open && <OtherGuard />}</>;
  }
  setConnected(false);
  await act(async () => { tree = create(<Screens open={false} />); });
  const oldAction = guard.requireAuth;
  expect(owner.canEdit).toBe(true);
  jest.mocked(getItemAsync).mockRejectedValue(new Error("locked"));
  await act(async () => tree.update(<Screens open />));
  expectReadOnly();
  jest.mocked(setItemAsync).mockClear();
  await act(async () => cacheAuthState(true, "cached"));
  expect(setItemAsync).not.toHaveBeenCalled();
  expectReadOnly();
  expect(oldAction({ feature: "saved" })).toBe(false);
  jest.mocked(getItemAsync).mockResolvedValue(storedAccount());
  await act(async () => guard.notifyAuthPending());
  await flushEffects();
  expect(owner.canEdit).toBe(true);
  expect(guard.authState).toBe(true);
});

it.each([true, false])("recognizes a stored sign-out on an offline restart with Clerk loaded %s", async (loaded) => {
  mockLoaded = loaded;
  setConnected(false);
  jest.mocked(getItemAsync).mockResolvedValue(JSON.stringify({ isSignedIn: false, timestamp: Date.now() }));
  await act(async () => { tree = create(<Account />); });
  expect(owner).toMatchObject({ storageUserId: null, canEdit: false, isSignedOut: true });
  expect(guard.isAuthenticated).toBe(false);
  if (loaded) expect(guard.authState).toBe(false);
});

it("retries a locked keychain while Clerk is still starting offline", async () => {
  mockLoaded = false;
  setConnected(false);
  jest.mocked(getItemAsync).mockRejectedValue(new Error("locked"));
  await act(async () => { tree = create(<Account />); });
  expect(guard.authState).toBeNull();
  expect(owner.storageUserId).toBeNull();
  jest.mocked(getItemAsync).mockResolvedValue(storedAccount());
  await act(async () => { expect(guard.requireAuth({ feature: "saved" })).toBe(false); });
  await flushEffects();
  expect(guard.authState).toBe(true);
  expect(owner.storageUserId).toBe("cached");
});

it.each(["another guard", "foreground"])("persists a confirmed sign-out after the keychain unlocks on %s", async (retry) => {
  const write = jest.mocked(setItemAsync);
  write.mockClear().mockRejectedValue(new Error("locked"));
  setConnected(true);
  setApiTransportForTests(async () => 1);
  function App() {
    useVerifiedAuthCache();
    return <Account />;
  }
  await act(async () => { tree = create(<App />); });
  await flushEffects();
  expect(guard.authState).toBe(false);
  expect(owner.isSignedOut).toBe(true);
  expect(write).toHaveBeenCalled();
  write.mockClear().mockImplementation(async (_key, value) => { jest.mocked(getItemAsync).mockResolvedValue(value); });
  await act(async () => {
    if (retry === "another guard") tree.update(<Account />);
    else jest.mocked(AppState.addEventListener).mock.lastCall?.[1]("active");
  });
  await flushEffects();
  expect(write).toHaveBeenCalledTimes(1);
  expect(await getCachedAuthState()).toMatchObject({ isSignedIn: false });
});

it("revokes the offline hint even if Clerk drops the live account before sign-out finishes", async () => {
  mockAccount = "cached";
  await startOffline();
  const signedOut = deferred<void>();
  const pending = promised(signedOutThenHintForgotten(() => signedOut.promise, authCacheCleared));
  mockAccount = null;
  await act(async () => tree.update(<Account />));
  await flushEffects();
  expect(owner.storageUserId).toBe("cached");
  const stale = guard.requireAuth;
  jest.mocked(deleteItemAsync).mockImplementationOnce(async () => {
    jest.mocked(getItemAsync).mockResolvedValue(null);
  });
  await act(async () => {
    signedOut.resolve();
    await pending;
  });
  expect(guard.authState).toBe(false);
  expect(owner).toMatchObject({ canEdit: false, storageUserId: null, isSignedOut: true });
  expect(stale({ feature: "submit_meet" })).toBe(false);
});

it("ends offline access at the seven-day boundary without a rerender or a network change", async () => {
  jest.useFakeTimers();
  try {
    const timestamp = Date.now() - 7 * 86_400_000 + 5000;
    jest.mocked(getItemAsync).mockResolvedValue(JSON.stringify({ isSignedIn: true, userId: "cached", timestamp }));
    await startOffline();
    const oldAction = guard.requireAuth;
    await act(async () => jest.advanceTimersByTimeAsync(5001));
    expect(guard.authState).toBe(false);
    expect(oldAction({ feature: "submit_meet" })).toBe(false);
    expect(owner).toMatchObject({ storageUserId: null, isSignedOut: false });
  } finally {
    jest.useRealTimers();
  }
});

it("discards an outstanding keychain read when sign-out clears the hint", async () => {
  const old = deferred<string>();
  setConnected(false);
  jest.mocked(getItemAsync).mockReturnValue(old.promise);
  await act(async () => { tree = create(<Account />); });
  expect(guard.readAuthState).toBeNull();
  await act(async () => clearAuthCache());
  expect(owner.isSignedOut).toBe(true);
  await act(async () => old.resolve(storedAccount()));
  expect(guard.authState).toBe(false);
  expect(owner).toMatchObject({ canEdit: false, storageUserId: null });
});

it("observes the first connection while the initial keychain read is still pending", async () => {
  const cached = deferred<string>();
  jest.mocked(getItemAsync).mockReturnValue(cached.promise);
  const ping = jest.fn().mockResolvedValue(1);
  setApiTransportForTests(ping);
  setConnected(null);
  await act(async () => { tree = create(<Account />); });
  expect(guard.readAuthState).toBeNull();
  await act(async () => setConnected(true));
  await act(async () => cached.resolve(storedAccount()));
  expect(ping).toHaveBeenCalledTimes(1);
  expect(guard.authState).toBe(false);
  expect(guard.readAuthState).toBe(false);
  expect(owner).toMatchObject({ storageUserId: null, isSignedOut: true });
});

it.each(["reconnect", "uncertain", "foreground"])("suspends saved-session edits immediately on %s without waiting for React", async (event) => {
  await startOffline();
  const canStillEdit = owner.stillValid;
  expect(canStillEdit()).toBe(true);
  const offline = await getNetworkState();
  const incoming = deferred<NetInfoState>();
  if (event === "foreground") jest.mocked(refresh).mockReturnValueOnce(incoming.promise);
  setApiTransportForTests(async () => { throw new Error("not confirmed"); });
  await act(async () => {
    if (event === "foreground") jest.mocked(AppState.addEventListener).mock.calls[0]?.[1]("active");
    else setConnected(event === "reconnect" ? true : null);
    expect(canStillEdit()).toBe(false);
    await Promise.resolve();
    expect(canStillEdit()).toBe(false);
  });
  await act(async () => {
    setConnected(false);
    incoming.resolve(offline);
  });
  await flushEffects();
  expect(owner.canEdit).toBe(true);
});

it("withdraws offline permissions throughout a stalled and then rejected foreground refresh", async () => {
  await startOffline();
  const incoming = deferred<NetInfoState>();
  jest.mocked(refresh).mockReturnValue(incoming.promise);
  const change = jest.mocked(AppState.addEventListener).mock.calls[0]?.[1];
  if (!change) throw new Error("Missing app state listener");
  await act(async () => change("active"));
  expectReadOnly();
  await act(async () => incoming.reject(new Error("radio not ready")));
  await flushEffects();
  expectReadOnly();
  await act(async () => setConnected(false));
  expect(owner.canEdit).toBe(true);
  expect(guard.authState).toBe(true);
});

it("withdraws expired offline permission on a failed refresh without losing the ordinary request fallback", async () => {
  const now = jest.spyOn(Date, "now").mockReturnValue(0);
  await startOffline();
  now.mockReturnValue(5000);
  const check = jest.mocked(refresh).mockClear().mockRejectedValue(new Error("no signal"));
  await act(async () => {
    await expect(Promise.all([promised(networkAvailable), promised(networkObserved)])).resolves.toEqual([false, null]);
  });
  await flushEffects();
  expectReadOnly();
  expect(check.mock.calls.length).toBeLessThanOrEqual(2);
  await act(async () => setConnected(false));
  expect(owner.canEdit).toBe(true);
});

it.each(["another screen", "a guarded action"])("shares recovery on the same connection after a retry from %s", async (trigger) => {
  await startOffline();
  const ping = jest.fn().mockRejectedValue(new Error("service down"));
  setApiTransportForTests(ping);
  await act(async () => setConnected(true));
  await flushEffects();
  expectReadOnly();
  expect(ping).toHaveBeenCalledTimes(1);
  ping.mockResolvedValue(1);
  await act(async () => {
    if (trigger === "another screen") await promised(networkObserved);
    else guard.notifyAuthPending();
  });
  await flushEffects();
  expect(guard.authState).toBe(false);
  expect(owner).toMatchObject({ canEdit: false, storageUserId: null, isSignedOut: true });
  expect(ping).toHaveBeenCalledTimes(2);
});

it("holds the draft and the current list read-only if a keychain recheck fails, then accepts a verified sign-out", async () => {
  await startOffline();
  jest.mocked(getItemAsync).mockRejectedValue(new Error("locked"));
  await act(async () => setConnected(null));
  await flushEffects();
  expectReadOnly();
  await act(async () => { expect(guard.requireAuth({ feature: "submit_meet" })).toBe(false); });
  await act(async () => setConnected(false));
  await flushEffects();
  expectReadOnly();
  setApiTransportForTests(async () => 1);
  await act(async () => setConnected(true));
  await flushEffects();
  expect(guard.readAuthState).toBe(false);
  expect(owner).toMatchObject({ isSignedOut: true, storageUserId: null });
});

it("removes a missing hint even when connectivity is inconclusive", async () => {
  await startOffline();
  jest.mocked(getItemAsync).mockResolvedValue(null);
  await act(async () => setConnected(null));
  await flushEffects();
  expect(guard.readAuthState).toBe(false);
  expect(owner.storageUserId).toBeNull();
});

it("rechecks a locked keychain when the user tries again without a network change", async () => {
  await startOffline();
  jest.mocked(getItemAsync).mockRejectedValue(new Error("locked"));
  await act(async () => setConnected(null));
  await act(async () => setConnected(false));
  await flushEffects();
  expectReadOnly();
  jest.mocked(getItemAsync).mockResolvedValue(storedAccount());
  await act(async () => guard.notifyAuthPending());
  await flushEffects();
  expect(guard.authState).toBe(true);
  expect(owner.canEdit).toBe(true);
});
