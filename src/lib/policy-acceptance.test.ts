import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Effect from "effect/Effect";

import { MeetCalApiError } from "@/lib/api/meetcal-api";
import { policyAcceptanceDue, policyAcceptanceRecorded } from "@/lib/api/policy-acceptances-api";
import { agreementKnownDue, agreementStillDue, policiesAgreed, POLICY_ACCEPTANCES_KEY } from "@/lib/policy-acceptance";
import { promised } from "@/test-support/promising";

jest.mock("@/lib/api/policy-acceptances-api", () => ({ policyAcceptanceDue: jest.fn(), policyAcceptanceRecorded: jest.fn() }));

const OFFLINE = new MeetCalApiError("offline", 0, "/users/me/policy-acceptances");
const onServer = new Set<string>();
const sent: [string | null, number][] = [];
const refusing = (failure: MeetCalApiError) => jest.mocked(policyAcceptanceRecorded).mockImplementation(() => Effect.fail(failure));
const accepting = () =>
  jest.mocked(policyAcceptanceRecorded).mockImplementation((token, acceptedAt) =>
    Effect.sync(() => {
      sent.push([token, acceptedAt]);
      onServer.add(String(token));
    }),
  );

const stillDue = (userId: string) => promised(agreementStillDue({ userId, accountCreatedAt: 500, getToken: async () => `token-${userId}` }));
const agreed = (userId: string, isCurrent = () => true) => policiesAgreed({ userId, getToken: async () => `token-${userId}` }, 1_000, isCurrent);
const waiting = async (): Promise<unknown> => JSON.parse((await AsyncStorage.getItem(POLICY_ACCEPTANCES_KEY)) ?? "[]");

const setItem = jest.mocked(AsyncStorage.setItem).getMockImplementation();
const fullDisk = () => jest.mocked(AsyncStorage.setItem).mockRejectedValue(new Error("disk full"));

beforeEach(async () => {
  jest.mocked(AsyncStorage.setItem).mockImplementation(setItem);
  await AsyncStorage.clear();
  sent.length = 0;
  onServer.clear();
  accepting();
  jest.mocked(policyAcceptanceDue).mockImplementation((token) => Effect.sync(() => !onServer.has(String(token))));
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.mocked(policyAcceptanceDue).mockClear();
});

it("is due until the account agrees, and its time is sent once", async () => {
  expect(await stillDue("ana")).toBe(true);
  expect(policyAcceptanceDue).toHaveBeenCalledWith("token-ana", 500);
  await promised(agreed("ana"));
  expect(await stillDue("ana")).toBe(false);
  expect(await stillDue("ana")).toBe(false);
  expect(sent).toEqual([["token-ana", 1_000]]);
  expect(await waiting()).toEqual([]);
});

it("asks the server once for an account that owes nothing", async () => {
  onServer.add("token-ana");
  expect(await stillDue("ana")).toBe(false);
  expect(await stillDue("ana")).toBe(false);
  expect(policyAcceptanceDue).toHaveBeenCalledTimes(1);
});

it("never settles one account by another's agreement", async () => {
  await promised(agreed("ana"));
  expect(await stillDue("bo")).toBe(true);
  expect(sent).toEqual([]);
});

it("does not ask again while an agreement waits on the device to be sent", async () => {
  refusing(OFFLINE);
  await promised(agreed("ana"));
  expect(await stillDue("ana")).toBe(false);
  expect(await waiting()).toEqual([{ acceptedAt: 1_000, userId: "ana" }]);

  accepting();
  expect(await stillDue("ana")).toBe(false);
  expect(sent).toEqual([["token-ana", 1_000]]);
  expect(await waiting()).toEqual([]);
});

it("lets an agreement be stored while another request is still running", async () => {
  jest.mocked(policyAcceptanceDue).mockImplementation(() => Effect.never);
  const checking = Effect.runFork(agreementStillDue({ userId: "bo", accountCreatedAt: 500, getToken: async () => "token-bo" }));
  await promised(agreed("ana"));
  expect(await waiting()).toEqual([{ acceptedAt: 1_000, userId: "ana" }]);
  checking.interruptUnsafe();
});

it("knows nothing when the server cannot be asked", async () => {
  jest.mocked(policyAcceptanceDue).mockImplementation(() => Effect.fail(OFFLINE));
  expect(await stillDue("ana")).toBeNull();
});

it.each([400, 403])("drops an agreement the server answers with %s, which it always will", async (status) => {
  refusing(new MeetCalApiError("refused", status, "/users/me/policy-acceptances"));
  await promised(agreed("ana"));
  await stillDue("ana");
  expect(await waiting()).toEqual([]);
  expect(console.error).toHaveBeenCalled();
});

it("checks with the server when storage cannot be read and keeps another account's queued agreement", async () => {
  await promised(agreed("bo"));
  const read = jest.mocked(AsyncStorage.getItem);
  const working = read.getMockImplementation();
  read.mockRejectedValue(new Error("unreadable"));
  try {
    expect(await stillDue("ana")).toBe(true);
    await promised(agreed("ana"));
    expect(await stillDue("ana")).toBe(false);
    expect(sent).toEqual([["token-ana", 1_000]]);
  } finally {
    read.mockImplementation(working);
  }
  expect(await waiting()).toEqual([{ acceptedAt: 1_000, userId: "bo" }]);
});

it("respects a queued agreement when only the cached answer is unreadable", async () => {
  refusing(OFFLINE);
  await promised(agreed("ana"));
  const read = jest.mocked(AsyncStorage.getItem);
  const queued = await AsyncStorage.getItem(POLICY_ACCEPTANCES_KEY);
  const working = read.getMockImplementation();
  read.mockImplementation(async (key) => {
    if (key === POLICY_ACCEPTANCES_KEY) return queued;
    throw new Error("unreadable");
  });
  try {
    expect(await stillDue("ana")).toBe(false);
    expect(policyAcceptanceDue).not.toHaveBeenCalled();
  } finally {
    read.mockImplementation(working);
  }
  expect(await waiting()).toEqual([{ acceptedAt: 1_000, userId: "ana" }]);
});

it("sends an agreement the device cannot hold straight to the server", async () => {
  fullDisk();
  expect(await stillDue("ana")).toBe(true);
  await promised(agreed("ana"));
  expect(sent).toEqual([["token-ana", 1_000]]);
  expect(await stillDue("ana")).toBe(false);
});

it("fails when neither the device nor the server can take the agreement, or the account has left", async () => {
  fullDisk();
  await expect(promised(agreed("ana", () => false))).rejects.toThrow("disk full");
  expect(sent).toEqual([]);
  refusing(OFFLINE);
  await expect(promised(agreed("ana"))).rejects.toThrow("offline");
});

it("remembers on the device that an account still has to agree, until it does", async () => {
  expect(await promised(agreementKnownDue("ana"))).toBe(false);
  await stillDue("ana");
  expect(await promised(agreementKnownDue("ana"))).toBe(true);
  expect(await promised(agreementKnownDue("bo"))).toBe(false);
  await promised(agreed("ana"));
  expect(await promised(agreementKnownDue("ana"))).toBe(false);
});

it("reads damaged storage as nothing to send", async () => {
  await AsyncStorage.setItem(POLICY_ACCEPTANCES_KEY, "{");
  await stillDue("ana");
  await AsyncStorage.setItem(POLICY_ACCEPTANCES_KEY, JSON.stringify([{ acceptedAt: "soon", userId: "ana" }]));
  await stillDue("ana");
  expect(sent).toEqual([]);
});
