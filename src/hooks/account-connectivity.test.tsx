import { refresh, type NetInfoState } from "@react-native-community/netinfo";
import React from "react";
import { AppState } from "react-native";
import { act, create } from "react-test-renderer";

import { useStorageUser } from "@/hooks/saved-sessions/useStorageUser";
import { useAuthGuard } from "@/hooks/useAuthGuard";
import { setApiTransportForTests } from "@/lib/api/transport";
import { getItemAsync } from "expo-secure-store";
import { promised } from "@/lib/effects";
import { networkAvailable, networkObserved } from "@/lib/networkUtils";
import { deferred, flushEffects } from "@/test-support/async";
import { setConnected } from "@/test-support/network";

jest.mock("react-native", () => ({ AppState: { addEventListener: jest.fn() } }));
jest.mock("@clerk/expo", () => ({ useUser: () => ({ isLoaded: true, user: null }) }));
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
  owner = useStorageUser(undefined, true);
  return null;
}

beforeEach(() => {
  jest.spyOn(console, "error").mockImplementation(() => {});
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
  setApiTransportForTests(null);
  jest.restoreAllMocks();
});

function expectReadOnly() {
  expect(guard.authState).toBeNull();
  expect(guard.readAuthState).toBe(true);
  expect(owner).toMatchObject({ canEdit: false, storageUserId: "cached", isSignedOut: false });
}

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
