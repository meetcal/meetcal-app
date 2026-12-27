import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import Purchases from "react-native-purchases";

import { planStored, storedStatus } from "@/lib/subscription-cache";
import { promising } from "@/test-support/promising";

const readStoredStatus = promising(storedStatus);
const storePlan = promising(planStored);

const mockStored = new Map<string, string>();
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async (key: string) => mockStored.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => void mockStored.set(key, value)),
}));
jest.mock("react-native-purchases", () => ({
  __esModule: true,
  default: { getAppUserID: jest.fn() },
}));
let mockSimulated: boolean | null = null;
jest.mock("@/config/development", () => ({
  getSimulatedSubscriptionStatus: () => mockSimulated,
}));

const EIGHT_DAYS_MS = 8 * 24 * 60 * 60 * 1000;

beforeEach(() => {
  mockStored.clear();
  mockSimulated = null;
  jest.mocked(Purchases.getAppUserID).mockResolvedValue("rc_user");
});

afterEach(() => {
  jest.restoreAllMocks();
});

it("answers the plan it stored, and calls it stale after a week", async () => {
  await storePlan("lifetime", null);
  const stored = { kind: "known", isSubscribed: true, plan: "lifetime" };
  await expect(readStoredStatus(undefined)).resolves.toEqual({ ...stored, stale: false });

  const later = Date.now() + EIGHT_DAYS_MS;
  jest.spyOn(Date, "now").mockReturnValue(later);
  await expect(readStoredStatus(undefined)).resolves.toEqual({ ...stored, stale: true });
});

it("knows nothing about a plan stored for another user", async () => {
  await storePlan("quarterly", "someone_else");
  await expect(readStoredStatus(undefined)).resolves.toEqual({ kind: "unknown" });
});

it("reads the signed-in account's plan, not the store user's, while the two differ", async () => {
  await storePlan("quarterly", "rc_user");
  await expect(readStoredStatus("someone_else")).resolves.toEqual({ kind: "unknown" });
  await storePlan("quarterly", "someone_else");
  await expect(readStoredStatus("someone_else")).resolves.toMatchObject({ isSubscribed: true });
});

it("knows nothing for a signed-out user, whoever the store still names", async () => {
  await storePlan("quarterly", "rc_user");
  await expect(readStoredStatus(null)).resolves.toEqual({ kind: "unknown" });
});

it("neither writes nor reads while a subscription is simulated", async () => {
  mockSimulated = true;
  await storePlan("quarterly", null);
  expect(mockStored.size).toBe(0);
  mockSimulated = null;
  await storePlan("quarterly", null);
  mockSimulated = true;
  await expect(readStoredStatus(undefined)).resolves.toEqual({ kind: "unknown" });
});

describe("when the phone's storage fails", () => {
  const broken = new Error("keychain is locked");

  beforeEach(() => {
    jest.spyOn(console, "error").mockImplementation(() => undefined);
  });

  it("knows nothing about a stored plan it cannot read, and reports why", async () => {
    await storePlan("quarterly", "rc_user");
    jest.mocked(SecureStore.getItemAsync).mockRejectedValueOnce(broken);
    await expect(readStoredStatus(undefined)).resolves.toEqual({ kind: "unknown" });
    expect(console.error).toHaveBeenCalledWith("Error reading the stored subscription:", broken);
  });

  it("reports a plan it could not store, and goes on", async () => {
    jest.mocked(SecureStore.setItemAsync).mockRejectedValueOnce(broken);
    await expect(storePlan("quarterly", "rc_user")).resolves.toBeUndefined();
    expect(console.error).toHaveBeenCalledWith("Error storing the subscription:", broken);
  });
});

describe("a plan an older version left in AsyncStorage", () => {
  const LEGACY_KEY = "subscription_cache_v2";
  const left = { isSubscribed: true, subscriptionType: "lifetime", timestamp: Date.now() };
  const known = { kind: "known", isSubscribed: true, plan: "lifetime", stale: false };

  beforeEach(async () => {
    await AsyncStorage.setItem(LEGACY_KEY, JSON.stringify(left));
  });

  it("moves to the secure store under the user who asks", async () => {
    await expect(readStoredStatus(undefined)).resolves.toEqual(known);
    expect([...mockStored.values()].map((stored) => JSON.parse(stored))).toEqual([{ ...left, appUserId: "rc_user" }]);
    await expect(AsyncStorage.getItem(LEGACY_KEY)).resolves.toBeNull();
    await expect(readStoredStatus("someone_else")).resolves.toEqual({ kind: "unknown" });
  });

  it("waits for a later read while the store cannot name its user", async () => {
    jest.mocked(Purchases.getAppUserID).mockResolvedValueOnce("");
    await expect(readStoredStatus(undefined)).resolves.toEqual({ kind: "unknown" });
    expect(mockStored.size).toBe(0);
    await expect(readStoredStatus(undefined)).resolves.toEqual(known);
  });

  it("is used even when the old copy cannot be removed", async () => {
    jest.spyOn(AsyncStorage, "removeItem").mockRejectedValueOnce(new Error("disk is full"));
    await expect(readStoredStatus(undefined)).resolves.toEqual(known);
  });

  it("is no error when it cannot be read", async () => {
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    jest.spyOn(AsyncStorage, "getItem").mockRejectedValueOnce(new Error("disk failed"));
    await expect(readStoredStatus(undefined)).resolves.toEqual({ kind: "unknown" });
    expect(console.error).not.toHaveBeenCalled();
  });
});
