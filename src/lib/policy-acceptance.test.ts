import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Effect from "effect/Effect";

import { MeetCalApiError } from "@/lib/api/meetcal-api";
import { policyAcceptanceRecorded } from "@/lib/api/policy-acceptances-api";
import { agreedPoliciesRecorded, policiesAgreed, POLICY_ACCEPTANCES_KEY, signUpAbandoned } from "@/lib/policy-acceptance";
import { promised } from "@/test-support/promising";

jest.mock("@/lib/api/policy-acceptances-api", () => ({ policyAcceptanceRecorded: jest.fn() }));

const sent: [string | null, number][] = [];
const accepting = () =>
  jest.mocked(policyAcceptanceRecorded).mockImplementation((token, acceptedAt) => Effect.sync(() => void sent.push([token, acceptedAt])));
const refusing = (failure: MeetCalApiError) => jest.mocked(policyAcceptanceRecorded).mockImplementation(() => Effect.fail(failure));

const signedIn = (userId: string) => promised(agreedPoliciesRecorded({ userId, getToken: async () => `token-${userId}` }));
const waiting = async (): Promise<unknown> => JSON.parse((await AsyncStorage.getItem(POLICY_ACCEPTANCES_KEY)) ?? "[]");

beforeEach(async () => {
  await AsyncStorage.clear();
  sent.length = 0;
  accepting();
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe("the agreement a new account was created under", () => {
  it("is sent once, with the time it was given, when the account signs in", async () => {
    await promised(policiesAgreed(1_000));
    await signedIn("ana");
    await signedIn("ana");
    expect(sent).toEqual([["token-ana", 1_000]]);
    expect(await waiting()).toEqual([]);
  });

  it("keeps the time of the last agreement when sign-up is started twice", async () => {
    await promised(policiesAgreed(1_000));
    await promised(policiesAgreed(2_000));
    await signedIn("ana");
    expect(sent).toEqual([["token-ana", 2_000]]);
  });

  it("waits on the device for the same user when it cannot be sent", async () => {
    refusing(new MeetCalApiError("offline", 0, "/users/me/policy-acceptances"));
    await promised(policiesAgreed(1_000));
    await signedIn("ana");
    expect(await waiting()).toEqual([{ acceptedAt: 1_000, userId: "ana" }]);

    accepting();
    await signedIn("bo");
    expect(sent).toEqual([]);
    await signedIn("ana");
    expect(sent).toEqual([["token-ana", 1_000]]);
  });

  it.each([400, 403])("is dropped when the server answers %s, which it always will", async (status) => {
    refusing(new MeetCalApiError("refused", status, "/users/me/policy-acceptances"));
    await promised(policiesAgreed(1_000));
    await signedIn("ana");
    expect(await waiting()).toEqual([]);
    expect(console.error).toHaveBeenCalled();
  });

  it("is forgotten when sign-up is abandoned, but not one a user already owns", async () => {
    refusing(new MeetCalApiError("offline", 0, "/users/me/policy-acceptances"));
    await promised(policiesAgreed(1_000));
    await signedIn("ana");
    await promised(policiesAgreed(2_000));
    await promised(signUpAbandoned);
    expect(await waiting()).toEqual([{ acceptedAt: 1_000, userId: "ana" }]);
  });

  it("fails when the device cannot store it, so sign-up does not go on without it", async () => {
    jest.spyOn(AsyncStorage, "setItem").mockRejectedValueOnce(new Error("disk full"));
    await expect(promised(policiesAgreed(1_000))).rejects.toThrow("disk full");
  });

  it("reads damaged storage as nothing to send", async () => {
    await AsyncStorage.setItem(POLICY_ACCEPTANCES_KEY, "{");
    await signedIn("ana");
    await AsyncStorage.setItem(POLICY_ACCEPTANCES_KEY, JSON.stringify([{ acceptedAt: "soon", userId: null }]));
    await signedIn("ana");
    expect(sent).toEqual([]);
  });
});
