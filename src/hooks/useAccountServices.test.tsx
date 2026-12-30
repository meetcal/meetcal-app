import React from "react";
import { OneSignal } from "react-native-onesignal";
import Purchases from "react-native-purchases";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Effect from "effect/Effect";

import { emailKnown } from "@/lib/api/email-subscriptions-api";
import { useAccountServices } from "@/hooks/useAccountServices";
import { accountAgeConfirmed } from "@/lib/known-age";
import { forgetKnownAge } from "@/test-support/known-age";
import { policyAgreementKnown, recordPremiumIntent, resetPremiumIntentState } from "@/lib/premium-intent";
import { deferred, flushEffects } from "@/test-support/async";
import { itemAt } from "@/test-support/checked-access";

type User = { id: string; primaryEmailAddress?: { emailAddress: string } | null };
const mockClerk: { isLoaded: boolean; user: User | null } = { isLoaded: true, user: null };
const mockPush = jest.fn();
const mockCalls: string[] = [];

jest.mock("@/config/development", () => ({ getSimulatedSubscriptionStatus: () => null }));
jest.mock("@clerk/expo", () => ({ useUser: () => mockClerk, useAuth: () => ({ getToken: async () => "clerk-token" }) }));
jest.mock("@/lib/api/email-subscriptions-api", () => ({ emailKnown: jest.fn() }));
jest.mock("expo-router", () => ({ router: { push: (href: unknown) => mockPush(href) } }));
jest.mock("react-native-purchases", () => ({
  __esModule: true,
  default: { logIn: jest.fn(), isAnonymous: jest.fn(), logOut: jest.fn(), setEmail: jest.fn(), setAttributes: jest.fn() },
}));
jest.mock("react-native-onesignal", () => ({
  OneSignal: {
    login: jest.fn(),
    logout: jest.fn(),
    User: {
      getExternalId: jest.fn(),
      getOnesignalId: jest.fn(),
      addEmail: jest.fn(),
      addTag: jest.fn(),
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
    },
  },
}));

type LogInAnswer = Awaited<ReturnType<typeof Purchases.logIn>>;
const answer = (subscribed = false) =>
  ({
    customerInfo: { entitlements: { active: subscribed ? { Subscriptions: { productIdentifier: "meetcal_quarterly" } } : {} } },
    created: false,
  }) as unknown as LogInAnswer;

const ANA: User = { id: "user_ana", primaryEmailAddress: { emailAddress: "ana@example.com" } };

function Harness() {
  useAccountServices();
  return null;
}

let tree: ReactTestRenderer | null = null;
let error: jest.SpyInstance;

async function show(user: User | null, isLoaded = true) {
  Object.assign(mockClerk, { user, isLoaded });
  act(() => {
    if (tree) tree.update(<Harness />);
    else tree = create(<Harness />);
  });
  await flushEffects();
}

const changeListener = () => itemAt(jest.mocked(OneSignal.User.addEventListener).mock.calls, -1)[1];
const linkedIds = () => jest.mocked(Purchases.setAttributes).mock.calls.map(([attributes]) => attributes.$onesignalUserId);

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  jest.mocked(emailKnown).mockReturnValue(Effect.succeed(false));
  forgetKnownAge();
  accountAgeConfirmed(ANA.id, null);
  resetPremiumIntentState();
  policyAgreementKnown(ANA.id, false);
  mockCalls.length = 0;
  const calls = (name: string) => () => void mockCalls.push(name);
  error = jest.spyOn(console, "error").mockImplementation(() => {});
  jest.mocked(Purchases.logIn).mockImplementation(async () => {
    mockCalls.push("purchases login");
    return answer();
  });
  jest.mocked(Purchases.isAnonymous).mockResolvedValue(false);
  jest.mocked(Purchases.logOut).mockImplementation(async () => {
    mockCalls.push("purchases logout");
    return answer().customerInfo;
  });
  jest.mocked(Purchases.setEmail).mockImplementation(async () => void mockCalls.push("purchases email"));
  jest.mocked(Purchases.setAttributes).mockResolvedValue(undefined);
  jest.mocked(OneSignal.login).mockImplementation(calls("push login"));
  jest.mocked(OneSignal.logout).mockImplementation(calls("push logout"));
  jest.mocked(OneSignal.User.addTag).mockImplementation(calls("push tag"));
  jest.mocked(OneSignal.User.addEmail).mockImplementation(calls("push email"));
  jest.mocked(OneSignal.User.getExternalId).mockResolvedValue(ANA.id);
  jest.mocked(OneSignal.User.getOnesignalId).mockResolvedValue("push_ana");
});

afterEach(() => {
  act(() => tree?.unmount());
  tree = null;
  error.mockRestore();
});

describe("following the signed-in account", () => {
  it("waits for Clerk before it touches either service", async () => {
    await show(null, false);
    expect(mockCalls).toEqual([]);
  });

  it("signs the account in to purchases, then to push, and links the two", async () => {
    await show(ANA);
    expect(mockCalls).toEqual(["purchases login", "push login", "push tag", "purchases email", "push email"]);
    expect(Purchases.logIn).toHaveBeenCalledWith(ANA.id);
    expect(Purchases.setEmail).toHaveBeenCalledWith("ana@example.com");
    expect(linkedIds()).toEqual(["push_ana"]);
    expect(error).not.toHaveBeenCalled();
  });

  it("leaves alone an email OneSignal already holds, which may have unsubscribed", async () => {
    jest.mocked(emailKnown).mockReturnValue(Effect.succeed(true));
    await show(ANA);
    expect(emailKnown).toHaveBeenCalledWith("clerk-token", "ana@example.com");
    expect(OneSignal.User.addEmail).not.toHaveBeenCalled();
  });

  it("holds the email until the server has said the account's age group, and nothing else", async () => {
    forgetKnownAge();
    await show(ANA);
    expect(mockCalls).toEqual(["purchases login", "push login", "push tag"]);
    expect(linkedIds()).toEqual(["push_ana"]);
    act(() => accountAgeConfirmed(ANA.id, null));
    await flushEffects();
    expect(Purchases.setEmail).toHaveBeenCalledWith("ana@example.com");
    expect(OneSignal.User.addEmail).toHaveBeenCalledWith("ana@example.com");
  });

  it.each(["under13", "13to17"] as const)("never subscribes an account that is %s to marketing email", async (group) => {
    accountAgeConfirmed(ANA.id, group);
    await show(ANA);
    expect(emailKnown).not.toHaveBeenCalled();
    expect(OneSignal.User.addEmail).not.toHaveBeenCalled();
  });

  it("tells the push and purchase services nothing new about a child under 13", async () => {
    accountAgeConfirmed(ANA.id, "under13");
    await show(ANA);
    expect(mockCalls).toEqual(["purchases login"]);
  });

  it("gives no email away when the server first says now that the account is under 13", async () => {
    forgetKnownAge();
    await show(ANA);
    act(() => accountAgeConfirmed(ANA.id, "under13"));
    await flushEffects();
    expect(Purchases.setEmail).not.toHaveBeenCalled();
    expect(OneSignal.User.addEmail).not.toHaveBeenCalled();
  });

  it("signs the account in to push once it is no longer held as a child's", async () => {
    accountAgeConfirmed(ANA.id, "under13");
    await show(ANA);
    act(() => accountAgeConfirmed(ANA.id, null));
    await flushEffects();
    expect(OneSignal.login).toHaveBeenCalledWith(ANA.id);
    expect(Purchases.setEmail).toHaveBeenCalledWith("ana@example.com");
  });

  it("subscribes the email even when purchases refuses it, and says so", async () => {
    const refusal = new Error("email refused");
    jest.mocked(Purchases.setEmail).mockRejectedValueOnce(refusal);
    await show(ANA);
    expect(OneSignal.User.addEmail).toHaveBeenCalledWith("ana@example.com");
    expect(error).toHaveBeenCalledWith("Error syncing authenticated user services:", refusal);
  });

  it("passes the email on even when the push ids cannot be linked", async () => {
    jest.mocked(OneSignal.User.getExternalId).mockRejectedValueOnce(new Error("no push id"));
    await show(ANA);
    expect(OneSignal.User.addEmail).toHaveBeenCalledWith("ana@example.com");
  });

  it("leaves the email out for an account that has none", async () => {
    await show({ id: ANA.id });
    expect(mockCalls).toEqual(["purchases login", "push login", "push tag"]);
  });

  it("signs both services out when nobody is signed in", async () => {
    await show(null);
    expect(mockCalls).toEqual(["push logout", "push tag", "purchases logout"]);
    expect(OneSignal.User.addEventListener).not.toHaveBeenCalled();
  });

  it("stops before push when the purchases sign-in fails, and says so", async () => {
    const refusal = new Error("store down");
    jest.mocked(Purchases.logIn).mockRejectedValueOnce(refusal);
    await show(ANA);
    expect(mockCalls).toEqual([]);
    expect(error).toHaveBeenCalledWith("Error syncing authenticated user services:", refusal);
  });

  it("reports a push service that throws", async () => {
    const bug = new Error("no native module");
    jest.mocked(OneSignal.logout).mockImplementationOnce(() => {
      throw bug;
    });
    await show(null);
    expect(error).toHaveBeenCalledWith("Error syncing authenticated user services:", bug);
    expect(Purchases.logOut).not.toHaveBeenCalled();
  });

  it("does not sign an account in to push once it has signed out", async () => {
    const login = deferred<LogInAnswer>();
    jest.mocked(Purchases.logIn).mockReturnValueOnce(login.promise);
    await show(ANA);
    await show(null);
    login.resolve(answer());
    await flushEffects();
    expect(mockCalls).toEqual(["push logout", "push tag", "purchases logout"]);
    expect(OneSignal.User.addEventListener).not.toHaveBeenCalled();
  });

  it("does not sign out of purchases an account that has already come back", async () => {
    const anonymous = deferred<boolean>();
    jest.mocked(Purchases.isAnonymous).mockReturnValueOnce(anonymous.promise);
    await show(null);
    await show(ANA);
    anonymous.resolve(false);
    await flushEffects();
    expect(Purchases.logOut).not.toHaveBeenCalled();
    expect(Purchases.logIn).toHaveBeenCalledWith(ANA.id);
  });

  it("passes on an address the account changed", async () => {
    await show(ANA);
    await show({ id: ANA.id, primaryEmailAddress: { emailAddress: "new@example.com" } });
    expect(Purchases.setEmail).toHaveBeenLastCalledWith("new@example.com");
    expect(OneSignal.User.addEmail).toHaveBeenLastCalledWith("new@example.com");
  });

  it("listens for push changes before it signs in to push", async () => {
    await show(ANA);
    const order = (mock: jest.Mock) => itemAt(mock.mock.invocationCallOrder, 0);
    expect(order(OneSignal.User.addEventListener as jest.Mock)).toBeLessThan(order(OneSignal.login as jest.Mock));
  });

  it("does not subscribe an email whose account signs out while it is saved", async () => {
    const saved = deferred();
    jest.mocked(Purchases.setEmail).mockReturnValueOnce(saved.promise);
    await show(ANA);
    act(() => tree?.unmount());
    saved.resolve();
    await flushEffects();
    expect(OneSignal.User.addEmail).not.toHaveBeenCalled();
  });
});

describe("the paywall a sign-in was for", () => {
  const intent = { userId: ANA.id, feature: "export-csv", from: "/(tabs)" };

  it("opens for an account without a subscription", async () => {
    recordPremiumIntent(intent);
    await show(ANA);
    expect(mockPush).toHaveBeenCalledWith({ pathname: "/shared-screens/paywall", params: { from: "/(tabs)", feature: "export-csv" } });
  });

  it.each([
    ["signs out", null],
    ["is signing in again", { ...ANA, primaryEmailAddress: { emailAddress: "new@example.com" } }],
  ])("waits for a new store answer once the account %s", async (_change, next) => {
    await show(ANA);
    const login = deferred<LogInAnswer>();
    if (next) jest.mocked(Purchases.logIn).mockReturnValueOnce(login.promise);
    await show(next);
    expect(recordPremiumIntent(intent)).toBeNull();
    login.resolve(answer());
    await flushEffects();
  });

  it("stays closed for a subscriber", async () => {
    jest.mocked(Purchases.logIn).mockResolvedValueOnce(answer(true));
    recordPremiumIntent(intent);
    await show(ANA);
    expect(mockPush).not.toHaveBeenCalled();
  });
});

describe("linking the push ID to purchases", () => {
  it("links nothing for another account's push ID or a missing one", async () => {
    jest.mocked(OneSignal.User.getExternalId).mockResolvedValueOnce("user_bo");
    await show(ANA);
    expect(linkedIds()).toEqual([]);

    jest.mocked(OneSignal.User.getOnesignalId).mockResolvedValueOnce(null);
    changeListener()({ current: { externalId: ANA.id } } as never);
    await flushEffects();
    expect(linkedIds()).toEqual([]);
  });

  it("links the ID a later change names, and stops listening when the account leaves", async () => {
    await show(ANA);
    const listener = changeListener();
    listener({ current: { externalId: ANA.id, onesignalId: "push_new" } } as never);
    await flushEffects();
    expect(linkedIds()).toEqual(["push_ana", "push_new"]);

    await show(null);
    expect(OneSignal.User.removeEventListener).toHaveBeenCalledWith("change", listener);
    listener({ current: { externalId: ANA.id, onesignalId: "push_late" } } as never);
    await flushEffects();
    expect(linkedIds()).toEqual(["push_ana", "push_new"]);
  });

  it("reports a change it could not link", async () => {
    await show(ANA);
    const refusal = new Error("attributes refused");
    jest.mocked(Purchases.setAttributes).mockRejectedValueOnce(refusal);
    changeListener()({ current: { externalId: ANA.id, onesignalId: "push_new" } } as never);
    await flushEffects();
    expect(error).toHaveBeenCalledWith("Error syncing OneSignal ID to RevenueCat:", refusal);
  });
});
