import { cacheAuthState, clearAuthCache, getCachedAuthState } from "@/test-support/promised-auth";
import { mockIsNetworkAvailable } from "@/test-support/mocked-network";
import { deferred } from "@/test-support/async";
import { attempting } from "@/lib/effects";
import { promised } from "@/test-support/promising";
import {
  authHintForDisplay,
  latestAuthHint,
  verifiedAuthCached,
} from "@/lib/authCache";

const refreshAuthCacheForVerifiedUser = (userId: string, online: () => Promise<boolean>, active?: () => boolean) =>
  promised(verifiedAuthCached(userId, attempting(online), active));

const mockStore = new Map<string, string>();

let mockWriteDelayMs: (value: string) => number = () => 0;

const mockWait = (ms: number) =>
  ms === 0 ? Promise.resolve() : new Promise((r) => setTimeout(r, ms));

jest.mock("expo-secure-store", () => ({
  setItemAsync: jest.fn(async (key: string, value: string) => {
    await mockWait(mockWriteDelayMs(value));
    mockStore.set(key, value);
  }),
  getItemAsync: jest.fn(async (key: string) => mockStore.get(key) ?? null),
  deleteItemAsync: jest.fn(async (key: string) => {
    mockStore.delete(key);
  }),
}));

jest.mock("@/lib/networkUtils", () => jest.requireActual("@/test-support/mocked-network"));

describe("auth cache", () => {
  beforeEach(async () => {
    mockStore.clear();
    mockWriteDelayMs = () => 0;
    jest.spyOn(console, "log").mockImplementation(() => {});
    jest.spyOn(console, "warn").mockImplementation(() => {});
    jest.spyOn(console, "error").mockImplementation(() => {});
    await clearAuthCache();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each(["expired", "signed-out", "replaced", "removed", "failed write"])(
    "only reuses a previously read hint for display until it is %s",
    async (change) => {
      const now = jest.spyOn(Date, "now").mockReturnValue(100);
      const secure = jest.requireMock("expo-secure-store");
      await cacheAuthState(true, "original");
      const initial = await getCachedAuthState();
      expect(initial?.userId).toBe("original");
      const unavailable = () => secure.getItemAsync.mockRejectedValueOnce(new Error("phone locked"));
      unavailable();
      await expect(Promise.all([promised(authHintForDisplay(initial)), getCachedAuthState()])).resolves.toEqual([
        { hint: initial, readOnly: true },
        null,
      ]);
      if (change === "expired") now.mockReturnValue(8 * 86_400_000);
      if (change === "signed-out") await cacheAuthState(false);
      if (change === "replaced") await cacheAuthState(true, "replacement");
      if (change === "removed") await clearAuthCache();
      if (change === "failed write") {
        secure.setItemAsync.mockRejectedValueOnce(new Error("write failed"));
        await cacheAuthState(true, "replacement");
      }
      unavailable();
      await expect(promised(authHintForDisplay(initial))).resolves.toEqual({ hint: null, readOnly: true });
    },
  );

  it("ignores the previous account after a replacement fails until a new decision is stored", async () => {
    await cacheAuthState(true, "original");
    jest.requireMock("expo-secure-store").setItemAsync.mockRejectedValueOnce(new Error("locked"));
    await cacheAuthState(true, "replacement");
    await expect(getCachedAuthState()).resolves.toBeNull();
    await cacheAuthState(true, "replacement");
    await expect(getCachedAuthState()).resolves.toMatchObject({ userId: "replacement" });
  });

  it("shares one keychain read between concurrent callers", async () => {
    await cacheAuthState(true, "user-1");
    const SecureStore = jest.requireMock("expo-secure-store");
    SecureStore.getItemAsync.mockClear();

    const reads = await Promise.all(
      Array.from({ length: 5 }, () => getCachedAuthState()),
    );

    expect(SecureStore.getItemAsync).toHaveBeenCalledTimes(1);
    expect(reads.every((read) => read?.userId === "user-1")).toBe(true);

    await getCachedAuthState();
    expect(SecureStore.getItemAsync).toHaveBeenCalledTimes(2);
  });

  it("retries a sign-out write that failed instead of deduping it as already persisted", async () => {
    await cacheAuthState(true, "user-1");
    const SecureStore = jest.requireMock("expo-secure-store");
    SecureStore.setItemAsync.mockRejectedValueOnce(new Error("keychain locked"));

    await expect(cacheAuthState(false)).resolves.toBeUndefined();
    await expect(getCachedAuthState()).resolves.toMatchObject({ isSignedIn: true });

    await cacheAuthState(false);
    await expect(getCachedAuthState()).resolves.toMatchObject({ isSignedIn: false });
  });

  it("treats a stored entry with a non-string userId or an array as invalid", async () => {
    mockStore.set(
      "auth_state_cache",
      JSON.stringify({ isSignedIn: true, timestamp: Date.now(), userId: 42 }),
    );
    await expect(getCachedAuthState()).resolves.toBeNull();
    mockStore.set("auth_state_cache", JSON.stringify([true]));
    await expect(getCachedAuthState()).resolves.toBeNull();
  });

  it("clears structurally invalid payloads", async () => {
    mockStore.set(
      "auth_state_cache",
      JSON.stringify({ isSignedIn: "yes", timestamp: "now" }),
    );
    await expect(getCachedAuthState()).resolves.toBeNull();
    expect(mockStore.has("auth_state_cache")).toBe(false);
  });

  it.each(["invalid", "expired"])("does not manufacture a sign-out when removing an %s entry fails", async (kind) => {
    const entry = JSON.stringify(kind === "invalid" ? {} : { isSignedIn: true, timestamp: Date.now() - 8 * 86_400_000 });
    mockStore.set("auth_state_cache", entry);
    const secure = jest.requireMock("expo-secure-store");
    secure.deleteItemAsync.mockRejectedValueOnce(new Error("locked"));
    secure.setItemAsync.mockClear();
    await expect(getCachedAuthState()).resolves.toBeNull();
    expect(secure.setItemAsync).not.toHaveBeenCalled();
    expect(mockStore.get("auth_state_cache")).toBe(entry);
  });

  it("can be cleared after a successful write", async () => {
    await cacheAuthState(true, "user-1");
    await clearAuthCache();
    await expect(getCachedAuthState()).resolves.toBeNull();
  });

  it("does not leave a signed-in entry behind when a sign-out races a sign-in", async () => {
    mockWriteDelayMs = (value) => (JSON.parse(value).isSignedIn ? 30 : 1);

    const signIn = cacheAuthState(true, "user-1");
    const signOut = cacheAuthState(false);
    const cleared = clearAuthCache();
    await Promise.all([signIn, signOut, cleared]);

    expect(mockStore.has("auth_state_cache")).toBe(false);
    await expect(getCachedAuthState()).resolves.toBeNull();
  });

  it("preserves the latest sign-in after a queued sign-out", async () => {
    await cacheAuthState(true, "user-1");
    await Promise.all([cacheAuthState(false), cacheAuthState(true, "user-1")]);
    await expect(getCachedAuthState()).resolves.toMatchObject({
      isSignedIn: true,
      userId: "user-1",
    });
  });

  it("preserves a sign-in queued after clearing the same user", async () => {
    await cacheAuthState(true, "user-1");
    await Promise.all([clearAuthCache(), cacheAuthState(true, "user-1")]);
    await expect(getCachedAuthState()).resolves.toMatchObject({
      isSignedIn: true,
      userId: "user-1",
    });
  });

  it.each(["1e400", "-1"])(
    "rejects an invalid cache timestamp %s",
    async (timestamp) => {
      mockStore.set("auth_state_cache", `{"isSignedIn":true,"timestamp":${timestamp}}`);
      await expect(getCachedAuthState()).resolves.toBeNull();
      expect(mockStore.has("auth_state_cache")).toBe(false);
    },
  );

  it("does not use, but also does not delete, an entry from implausibly far in the future", async () => {
    const SecureStore = jest.requireMock("expo-secure-store") as {
      deleteItemAsync: jest.Mock;
    };
    const writtenAt = Date.now();
    await cacheAuthState(true, "user-1");
    SecureStore.deleteItemAsync.mockClear();

    jest.useFakeTimers();
    try {
      jest.setSystemTime(writtenAt - 8 * 24 * 60 * 60 * 1000);
      await expect(getCachedAuthState()).resolves.toBeNull();
      expect(SecureStore.deleteItemAsync).not.toHaveBeenCalled();
      expect(mockStore.has("auth_state_cache")).toBe(true);

      jest.setSystemTime(writtenAt + 60 * 1000);
      await expect(getCachedAuthState()).resolves.toMatchObject({
        isSignedIn: true,
        userId: "user-1",
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it("keeps an entry whose timestamp is slightly in the future", async () => {
    const timestamp = Date.now() + 60 * 60 * 1000;
    mockStore.set(
      "auth_state_cache",
      JSON.stringify({ isSignedIn: true, timestamp, userId: "user-1" }),
    );
    await expect(getCachedAuthState()).resolves.toMatchObject({
      isSignedIn: true,
      userId: "user-1",
    });
    expect(mockStore.has("auth_state_cache")).toBe(true);
  });

  it.each(["expired", "invalid"])("keeps a live verification during cleanup of an %s hint", async (kind) => {
    const stale = { userId: "old", isSignedIn: true, timestamp: Date.now() - 8 * 86_400_000 };
    mockStore.set("auth_state_cache", JSON.stringify(kind === "expired" ? stale : { userId: "old" }));
    const connectivity = deferred<boolean>();
    const refresh = refreshAuthCacheForVerifiedUser("current", () => connectivity.promise);
    expect(await getCachedAuthState()).toBeNull();
    expect(mockStore.has("auth_state_cache")).toBe(false);
    connectivity.resolve(true);
    await refresh;
    expect(await getCachedAuthState()).toMatchObject({ userId: "current", isSignedIn: true });
  });

  it("slides the expiry for a verified user only while online", async () => {
    const stale = Date.now() - 6 * 24 * 60 * 60 * 1000;
    mockStore.set(
      "auth_state_cache",
      JSON.stringify({ isSignedIn: true, timestamp: stale, userId: "user-1" }),
    );
    await getCachedAuthState();

    await refreshAuthCacheForVerifiedUser("user-1", async () => false);
    expect(JSON.parse(mockStore.get("auth_state_cache")!).timestamp).toBe(stale);

    await refreshAuthCacheForVerifiedUser("user-1", async () => {
      throw new Error("probe failed");
    });
    expect(JSON.parse(mockStore.get("auth_state_cache")!).timestamp).toBe(stale);

    await refreshAuthCacheForVerifiedUser("user-1", async () => true);
    expect(JSON.parse(mockStore.get("auth_state_cache")!).timestamp).toBeGreaterThan(stale);
  });

  it.each(["clear", "signed-out", "switch", "deduplicated", "failed-clear"])(
    "discards a delayed connectivity answer after a later %s decision",
    async (change) => {
      await cacheAuthState(true, "current");
      const connectivity = deferred<boolean>();
      const refresh = refreshAuthCacheForVerifiedUser("old", () => connectivity.promise);
      if (change === "failed-clear") jest.requireMock("expo-secure-store").deleteItemAsync.mockRejectedValueOnce(new Error("busy"));
      if (change === "clear" || change === "failed-clear") await clearAuthCache();
      if (change === "signed-out") await cacheAuthState(false);
      if (change === "switch") await cacheAuthState(true, "next");
      if (change === "deduplicated") await cacheAuthState(true, "current");
      connectivity.resolve(true);
      await refresh;
      const expected = change === "switch" ? "next" : "current";
      if (change === "clear" || change === "failed-clear") expect(await getCachedAuthState()).toBeNull();
      else if (change === "signed-out") expect(await getCachedAuthState()).toMatchObject({ isSignedIn: false });
      else expect(await getCachedAuthState()).toMatchObject({ isSignedIn: true, userId: expected });
    },
  );

  it("keeps a newer verified user when two network checks finish in reverse order", async () => {
    const first = deferred<boolean>();
    const old = refreshAuthCacheForVerifiedUser("old", () => first.promise);
    await refreshAuthCacheForVerifiedUser("new", async () => true);
    first.resolve(true);
    await old;
    expect(await getCachedAuthState()).toMatchObject({ userId: "new" });
  });

  it("does not restore an old user when a new user has no network", async () => {
    const first = deferred<boolean>();
    const old = refreshAuthCacheForVerifiedUser("old", () => first.promise);
    await refreshAuthCacheForVerifiedUser("new", async () => false);
    first.resolve(true);
    await old;
    expect(await getCachedAuthState()).toBeNull();
  });

  it("shares verification across screens even if the latest screen unmounts", async () => {
    const first = deferred<boolean>();
    const guard = refreshAuthCacheForVerifiedUser("same", () => first.promise);
    await refreshAuthCacheForVerifiedUser("same", async () => true, () => false);
    expect(await getCachedAuthState()).toBeNull();
    first.resolve(true);
    await guard;
    expect(await getCachedAuthState()).toMatchObject({ userId: "same" });
  });

  it("discards a read that resolves after sign-out clears the cache", async () => {
    await cacheAuthState(true, "user-1");
    const staleValue = mockStore.get("auth_state_cache");
    let resolveRead!: (value: string | undefined) => void;
    jest.requireMock("expo-secure-store").getItemAsync.mockImplementationOnce(
      () => new Promise((resolve) => { resolveRead = resolve; }),
    );
    const reading = getCachedAuthState();
    await Promise.resolve();
    await clearAuthCache();
    resolveRead(staleValue);
    await expect(reading).resolves.toBeNull();
    await cacheAuthState(true, "user-1");
    expect(mockStore.has("auth_state_cache")).toBe(true);
  });

  it("reads no hint for an account whose sign-out waits behind the read", async () => {
    mockWriteDelayMs = () => 5;
    jest.requireMock("expo-secure-store").deleteItemAsync.mockImplementationOnce(async (key: string) => {
      await mockWait(5);
      mockStore.delete(key);
    });
    const signingIn = cacheAuthState(true, "user-1");
    const reading = getCachedAuthState();
    const signingOut = clearAuthCache();
    await signingIn;
    mockWriteDelayMs = () => 0;

    await expect(reading).resolves.toBeNull();
    await signingOut;
    expect(latestAuthHint.value).toBeNull();
    await cacheAuthState(true, "user-1");
    expect(mockStore.has("auth_state_cache")).toBe(true);
  });

  it("expires signed-in hints after seven days even while offline", async () => {
    mockIsNetworkAvailable.mockResolvedValue(false);
    mockStore.set("auth_state_cache", JSON.stringify({
      isSignedIn: true,
      userId: "user-1",
      timestamp: Date.now() - 8 * 24 * 60 * 60 * 1000,
    }));
    await expect(getCachedAuthState()).resolves.toBeNull();
    expect(mockStore.has("auth_state_cache")).toBe(false);
  });

  it("slides the expiry when the same state is re-verified a day later", async () => {
    const dayZero = Date.UTC(2026, 0, 1, 12);
    jest.spyOn(Date, "now").mockReturnValue(dayZero);
    await cacheAuthState(true, "user-1");
    expect(JSON.parse(mockStore.get("auth_state_cache")!).timestamp).toBe(
      dayZero,
    );

    const daySix = dayZero + 6 * 24 * 60 * 60 * 1000;
    jest.spyOn(Date, "now").mockReturnValue(daySix);
    await getCachedAuthState();
    await cacheAuthState(true, "user-1");
    expect(JSON.parse(mockStore.get("auth_state_cache")!).timestamp).toBe(
      daySix,
    );

    const dayEight = dayZero + 8 * 24 * 60 * 60 * 1000;
    jest.spyOn(Date, "now").mockReturnValue(dayEight);
    await expect(getCachedAuthState()).resolves.toMatchObject({
      isSignedIn: true,
    });
  });

  it.each(["missing", "malformed"])("restores a %s entry on the next successful verification", async (state) => {
    await cacheAuthState(true, "user-1");
    if (state === "missing") mockStore.delete("auth_state_cache");
    else mockStore.set("auth_state_cache", "{");
    await expect(getCachedAuthState()).resolves.toBeNull();
    await refreshAuthCacheForVerifiedUser("user-1", async () => true);
    await expect(getCachedAuthState()).resolves.toMatchObject({ isSignedIn: true, userId: "user-1" });
  });

  it("publishes the exact stored hint when concurrent decisions agree on a replacement", async () => {
    await cacheAuthState(true, "original");
    const writes = jest.requireMock("expo-secure-store").setItemAsync.mockClear();
    await Promise.all([cacheAuthState(true, "next"), cacheAuthState(true, "next")]);
    expect(writes).toHaveBeenCalledTimes(1);
    expect(latestAuthHint.value).toMatchObject({ isSignedIn: true, userId: "next" });
    expect(JSON.stringify(latestAuthHint.value)).toBe(mockStore.get("auth_state_cache"));
  });

  it("does not rewrite an unchanged entry within the refresh interval", async () => {
    const setItemAsync = jest.requireMock("expo-secure-store")
      .setItemAsync as jest.Mock;
    await cacheAuthState(true, "user-1");
    const writes = setItemAsync.mock.calls.length;
    await cacheAuthState(true, "user-1");
    expect(setItemAsync.mock.calls.length).toBe(writes);
  });
});
