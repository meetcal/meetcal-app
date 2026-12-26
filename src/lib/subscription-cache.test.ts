import Purchases from "react-native-purchases";

import { readStoredStatus, storePlan } from "@/lib/subscription-cache";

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
  await expect(readStoredStatus(undefined)).resolves.toEqual({ kind: "unknown" });
});
