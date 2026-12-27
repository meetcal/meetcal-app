import { refresh, type NetInfoState } from "@react-native-community/netinfo";
import React from "react";
import { AppState } from "react-native";
import { act, create } from "react-test-renderer";

import { useStorageUser } from "@/hooks/saved-sessions/useStorageUser";
import { useAuthGuard } from "@/hooks/useAuthGuard";
import { setApiTransportForTests } from "@/lib/api/transport";
import { promised } from "@/lib/effects";
import { networkObserved } from "@/lib/networkUtils";
import { deferred, flushEffects } from "@/test-support/async";
import { setConnected } from "@/test-support/network";

jest.mock("react-native", () => ({ AppState: { addEventListener: jest.fn() } }));
jest.mock("@clerk/expo", () => ({ useUser: () => ({ isLoaded: true, user: null }) }));
jest.mock("expo-router", () => ({ useRouter: () => ({}) }));
jest.mock("@/lib/toast", () => ({ showToast: jest.fn() }));
jest.mock("@/lib/authCache", () => ({
  getCachedAuthState: async () => ({ isSignedIn: true, userId: "cached" }),
  refreshAuthCacheForVerifiedUser: jest.fn(),
}));

let guard: ReturnType<typeof useAuthGuard>;
let owner: ReturnType<typeof useStorageUser>;
let tree: ReturnType<typeof create>;

function Account() {
  guard = useAuthGuard();
  owner = useStorageUser(undefined, true);
  return null;
}

beforeEach(async () => {
  jest.spyOn(console, "error").mockImplementation(() => {});
  setConnected(false);
  await act(async () => { tree = create(<Account />); });
  expect(guard.authState).toBe(true);
  expect(owner.canEdit).toBe(true);
});

afterEach(async () => {
  await act(async () => tree.unmount());
  setApiTransportForTests(null);
  jest.restoreAllMocks();
});

function expectReadOnly() {
  expect(guard.authState).toBeNull();
  expect(owner).toMatchObject({ canEdit: false, storageUserId: "cached", isSignedOut: false });
}

it("withdraws offline permissions throughout a stalled and then rejected foreground refresh", async () => {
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

it.each(["another screen", "a guarded action"])("shares recovery on the same connection after a retry from %s", async (trigger) => {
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
