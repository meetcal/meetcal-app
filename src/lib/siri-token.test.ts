import * as Effect from "effect/Effect";
import { promised } from "@/lib/effects";
import { promising } from "@/test-support/promising";
import { MeetCalApiError } from "@/lib/api/meetcal-api";
import * as fs from "fs";
import * as path from "path";
import * as SecureStore from "expo-secure-store";

import { siriTokenIssued, apiTokenRevoked } from "@/lib/api/siri-tokens-api";
import {
  storedSiriToken,
  resetSiriTokenForTests,
  SIRI_TOKEN_KEY,
  SIRI_TOKEN_KEYCHAIN_SERVICE,
  SIRI_TOKEN_RENEW_BEFORE_MS,
  SIRI_TOKEN_RETRY_AFTER_MS,
  siriTokenSynced,
  type SiriTokenState,
  type StoredSiriToken,
} from "./siri-token";

const syncSiriToken = promising(siriTokenSynced);
const readStoredSiriToken = () => promised(storedSiriToken);
const revoked = jest.fn<void, [string]>();
const mockStore = new Map<string, string>();
const mockStoreOptions: unknown[] = [];

jest.mock("expo-secure-store", () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  setItemAsync: jest.fn(async (key: string, value: string, options: unknown) => {
    mockStoreOptions.push(options);
    mockStore.set(key, value);
  }),
  getItemAsync: jest.fn(async (key: string) => mockStore.get(key) ?? null),
  deleteItemAsync: jest.fn(async (key: string) => {
    mockStore.delete(key);
  }),
}));

jest.mock("@/lib/api/siri-tokens-api", () => ({
  siriTokenIssued: jest.fn(),
  apiTokenRevoked: jest.fn(),
}));

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;
const clock = () => NOW;

const issued = (id: string, expiresAt = NOW + 90 * DAY) => ({ token: `jwt-${id}`, tokenId: id, expiresAt });
const stored = (): StoredSiriToken | null => {
  const raw = mockStore.get(SIRI_TOKEN_KEY);
  return raw === undefined ? null : (JSON.parse(raw) as StoredSiriToken);
};
const store = (token: StoredSiriToken) => mockStore.set(SIRI_TOKEN_KEY, JSON.stringify(token));

const state = (overrides: Partial<SiriTokenState> = {}): SiriTokenState => ({
  isLoaded: true,
  userId: "user_a",
  subscribed: true,
  getClerkToken: jest.fn(async () => "clerk-token"),
  ...overrides,
});

beforeEach(() => {
  mockStore.clear();
  mockStoreOptions.length = 0;
  resetSiriTokenForTests();
  jest.mocked(siriTokenIssued).mockReset().mockReturnValue(Effect.succeed(issued("t1")));
  revoked.mockReset();
  jest.mocked(apiTokenRevoked).mockReset().mockImplementation((token) => Effect.sync(() => revoked(token)));
  jest.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

describe("syncSiriToken", () => {
  it("issues a token for a signed-in subscriber who has none, and stores it where Siri reads it", async () => {
    await syncSiriToken(state(), clock);
    expect(siriTokenIssued).toHaveBeenCalledWith("clerk-token");
    expect(stored()).toEqual({ ...issued("t1"), userId: "user_a" });
    expect(mockStoreOptions).toEqual([{ keychainService: SIRI_TOKEN_KEYCHAIN_SERVICE, keychainAccessible: 1 }]);
  });

  it("keeps a token that is far from expiring", async () => {
    store({ ...issued("t0", NOW + SIRI_TOKEN_RENEW_BEFORE_MS + 1), userId: "user_a" });
    await syncSiriToken(state(), clock);
    expect(siriTokenIssued).not.toHaveBeenCalled();
    expect(revoked).not.toHaveBeenCalled();
    expect(stored()?.tokenId).toBe("t0");
  });

  it("replaces a token expiring within two weeks, then ends the old one", async () => {
    store({ ...issued("t0", NOW + SIRI_TOKEN_RENEW_BEFORE_MS), userId: "user_a" });
    await syncSiriToken(state(), clock);
    expect(stored()?.tokenId).toBe("t1");
    expect(revoked).toHaveBeenCalledWith("jwt-t0");
  });

  it("does not revoke the token Siri still reads until its replacement is stored", async () => {
    store({ ...issued("old", NOW + 1000), userId: "user_a" });
    const seen: (string | undefined)[] = [];
    revoked.mockImplementationOnce(() => {
      seen.push(stored()?.tokenId);
    });
    await syncSiriToken(state(), clock);
    expect(seen).toEqual(["t1"]);
  });

  it("replaces an expired token without trying to end it", async () => {
    store({ ...issued("t0", NOW - 1), userId: "user_a" });
    await syncSiriToken(state(), clock);
    expect(stored()?.tokenId).toBe("t1");
    expect(revoked).not.toHaveBeenCalled();
  });

  it("issues nothing for a free user or before Clerk loads, and leaves a held token alone", async () => {
    await syncSiriToken(state({ subscribed: false }), clock);
    await syncSiriToken(state({ isLoaded: false, userId: null }), clock);
    expect(siriTokenIssued).not.toHaveBeenCalled();
    store({ ...issued("t0"), userId: "user_a" });
    await syncSiriToken(state({ subscribed: false }), clock);
    await syncSiriToken(state({ isLoaded: false, userId: null }), clock);
    expect(revoked).not.toHaveBeenCalled();
    expect(stored()?.tokenId).toBe("t0");
  });

  it("on sign-out, ends the token with itself and deletes it", async () => {
    store({ ...issued("t0"), userId: "user_a" });
    await syncSiriToken(state({ userId: null }), clock);
    expect(revoked).toHaveBeenCalledWith("jwt-t0");
    expect(stored()).toBeNull();
    expect(siriTokenIssued).not.toHaveBeenCalled();
  });

  it("on a change of user, ends the previous user's token and issues the new user one", async () => {
    store({ ...issued("t0"), userId: "user_a" });
    await syncSiriToken(state({ userId: "user_b" }), clock);
    expect(revoked).toHaveBeenCalledWith("jwt-t0");
    expect(stored()).toEqual({ ...issued("t1"), userId: "user_b" });
  });

  it("invalidates and revokes the previous token even if keychain deletion fails", async () => {
    store({ ...issued("t0"), userId: "user_a" });
    jest.mocked(SecureStore.deleteItemAsync).mockRejectedValueOnce(new Error("delete failed"));
    await syncSiriToken(state({ userId: null }), clock);
    expect(revoked).toHaveBeenCalledWith("jwt-t0");
    expect(stored()).toBeNull();
  });

  it("still revokes on sign-out when neither deletion nor overwriting the keychain works", async () => {
    store({ ...issued("old"), userId: "user_a" });
    const locked = new Error("keychain locked");
    jest.mocked(SecureStore.deleteItemAsync).mockRejectedValueOnce(locked);
    jest.mocked(SecureStore.setItemAsync).mockRejectedValueOnce(locked);
    await syncSiriToken(state({ userId: null }), clock);
    expect(revoked).toHaveBeenCalledWith("jwt-old");
    expect(console.warn).toHaveBeenCalledWith("[siri-token] could not update the Siri token", locked);
    expect(siriTokenIssued).not.toHaveBeenCalled();
    expect(stored()?.tokenId).toBe("old");

    await syncSiriToken(state(), clock);
    expect(stored()?.tokenId).toBe("t1");
    expect(revoked).toHaveBeenCalledTimes(1);
  });

  it("retries an unconfirmed revocation even while the keychain still refuses cleanup", async () => {
    store({ ...issued("old"), userId: "user_a" });
    const locked = new Error("keychain locked");
    jest.mocked(SecureStore.deleteItemAsync).mockRejectedValueOnce(locked).mockRejectedValueOnce(locked);
    jest.mocked(SecureStore.setItemAsync).mockRejectedValueOnce(locked).mockRejectedValueOnce(locked);
    jest.mocked(apiTokenRevoked).mockReturnValueOnce(Effect.fail(new MeetCalApiError("offline", 503, "")));
    const signedOut = state({ userId: null });
    await syncSiriToken(signedOut, clock);
    expect(revoked).not.toHaveBeenCalled();
    await syncSiriToken(signedOut, clock);
    expect(revoked).toHaveBeenCalledWith("jwt-old");
    expect(stored()?.tokenId).toBe("old");
    await syncSiriToken(signedOut, clock);
    expect(stored()).toBeNull();
    expect(revoked).toHaveBeenCalledTimes(1);
  });

  it("does not replace a token when the keychain cannot be read", async () => {
    store({ ...issued("old"), userId: "user_a" });
    const locked = new Error("keychain locked");
    jest.mocked(SecureStore.getItemAsync).mockRejectedValueOnce(locked);
    await syncSiriToken(state(), clock);
    expect(stored()?.tokenId).toBe("old");
    expect(siriTokenIssued).not.toHaveBeenCalled();
    expect(revoked).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledWith("[siri-token] could not update the Siri token", locked);
  });

  it("deletes the token on sign-out even when it cannot be ended (offline)", async () => {
    jest.mocked(apiTokenRevoked).mockReturnValue(Effect.fail(new MeetCalApiError("offline", 503, "")));
    store({ ...issued("t0"), userId: "user_a" });
    await expect(syncSiriToken(state({ userId: null }), clock)).resolves.toBeUndefined();
    expect(stored()).toBeNull();
  });

  it("deletes a stored value it cannot read", async () => {
    mockStore.set(SIRI_TOKEN_KEY, "{not json");
    await expect(readStoredSiriToken()).resolves.toBeNull();
    expect(mockStore.has(SIRI_TOKEN_KEY)).toBe(false);
    mockStore.set(SIRI_TOKEN_KEY, JSON.stringify({ token: "jwt", tokenId: "t", expiresAt: "soon", userId: "u" }));
    await expect(readStoredSiriToken()).resolves.toBeNull();
  });

  it("does not throw when issuing fails, and waits before asking again", async () => {
    jest.mocked(siriTokenIssued).mockReturnValue(Effect.fail(new MeetCalApiError("503 sign-in tokens are not configured", 503, "")));
    await expect(syncSiriToken(state(), clock)).resolves.toBeUndefined();
    await syncSiriToken(state(), clock);
    expect(siriTokenIssued).toHaveBeenCalledTimes(1);
    jest.mocked(siriTokenIssued).mockReturnValue(Effect.succeed(issued("t1")));
    await syncSiriToken(state(), () => NOW + SIRI_TOKEN_RETRY_AFTER_MS);
    expect(stored()?.tokenId).toBe("t1");
  });

  it("does not make another user wait out the first user's retry", async () => {
    jest.mocked(siriTokenIssued).mockReturnValueOnce(Effect.fail(new MeetCalApiError("offline", 503, "")));
    await syncSiriToken(state({ userId: "user_a" }), clock);
    jest.mocked(siriTokenIssued).mockReturnValue(Effect.succeed(issued("t_b")));
    await syncSiriToken(state({ userId: "user_b" }), clock);
    expect(stored()).toMatchObject({ tokenId: "t_b", userId: "user_b" });
  });

  it("keeps the renewed token when ending the old one fails", async () => {
    store({ ...issued("t_old", NOW + 1000), userId: "user_a" });
    jest.mocked(siriTokenIssued).mockReturnValue(Effect.succeed(issued("t_new")));
    jest.mocked(apiTokenRevoked).mockReturnValueOnce(Effect.fail(new MeetCalApiError("offline", 503, "")));
    await expect(syncSiriToken(state(), clock)).resolves.toBeUndefined();
    expect(stored()?.tokenId).toBe("t_new");
  });

  it("ends a token it could not store, so nobody holds a live one", async () => {
    const SecureStore = jest.requireMock("expo-secure-store") as { setItemAsync: jest.Mock };
    SecureStore.setItemAsync.mockRejectedValueOnce(new Error("keychain locked"));
    await expect(syncSiriToken(state(), clock)).resolves.toBeUndefined();
    expect(revoked).toHaveBeenCalledWith("jwt-t1");
    expect(stored()).toBeNull();
  });

  it("leaves the previous token in place and backs off after a failed renewal write", async () => {
    store({ ...issued("old", NOW + 1000), userId: "user_a" });
    jest.mocked(SecureStore.setItemAsync).mockRejectedValueOnce(new Error("keychain locked"));
    await syncSiriToken(state(), clock);
    await syncSiriToken(state(), () => NOW + SIRI_TOKEN_RETRY_AFTER_MS - 1);
    expect(siriTokenIssued).toHaveBeenCalledTimes(1);
    expect(revoked).toHaveBeenCalledTimes(1);
    expect(revoked).toHaveBeenCalledWith("jwt-t1");
    expect(stored()?.tokenId).toBe("old");
    await syncSiriToken(state(), () => NOW + SIRI_TOKEN_RETRY_AFTER_MS);
    expect(stored()?.tokenId).toBe("t1");
  });

  it("issues nothing without a Clerk session token", async () => {
    await syncSiriToken(state({ getClerkToken: async () => null }), clock);
    expect(siriTokenIssued).not.toHaveBeenCalled();
  });

  it("runs one at a time, so overlapping checks issue once", async () => {
    await Promise.all([syncSiriToken(state(), clock), syncSiriToken(state(), clock)]);
    expect(siriTokenIssued).toHaveBeenCalledTimes(1);
  });
});

describe("Siri's reader (plugins/ios-app-intents/MeetCalAPI.swift)", () => {
  const ROOT = path.join(__dirname, "..", "..");
  const swift = fs.readFileSync(path.join(ROOT, "plugins", "ios-app-intents", "MeetCalAPI.swift"), "utf8");

  it("reads the keychain item this module writes", () => {
    expect(swift).toContain(`static let service = "${SIRI_TOKEN_KEYCHAIN_SERVICE}:no-auth"`);
    expect(swift).toContain(`static let account = "${SIRI_TOKEN_KEY}"`);
  });

  it("matches where expo-secure-store puts an item without biometric protection", () => {
    const module = fs.readFileSync(path.join(ROOT, "node_modules", "expo-secure-store", "ios", "SecureStoreModule.swift"), "utf8");
    expect(module).toContain('var service = options.keychainService ?? "app"');
    expect(module).toContain('service.append(":\\(requireAuthentication ? "auth" : "no-auth")")');
    expect(module).toContain("kSecAttrAccount as String: encodedKey");
    expect(module).toContain("let encodedKey = Data(key.utf8)");
  });
});
