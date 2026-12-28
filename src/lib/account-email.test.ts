import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Effect from "effect/Effect";
import { OneSignal } from "react-native-onesignal";

import { accountEmailSubscribedOnce } from "@/lib/account-email";
import { emailKnown } from "@/lib/api/email-subscriptions-api";
import { promised } from "@/test-support/promising";

jest.mock("react-native-onesignal", () => ({ OneSignal: { User: { addEmail: jest.fn() } } }));
jest.mock("@/lib/api/email-subscriptions-api", () => ({ emailKnown: jest.fn() }));

const launch = (email = "ana@example.com", isCurrent = () => true) =>
  promised(accountEmailSubscribedOnce({ userId: "ana", email, getToken: async () => "clerk-token" }, isCurrent));
const added = () => jest.mocked(OneSignal.User.addEmail).mock.calls.flat();

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.clearAllMocks();
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.mocked(emailKnown).mockReturnValue(Effect.succeed(false));
});

it("subscribes a new account's email once, not on every launch", async () => {
  await launch();
  await launch();
  expect(added()).toEqual(["ana@example.com"]);
  expect(emailKnown).toHaveBeenCalledTimes(1);
});

it("never subscribes again an email OneSignal already holds, which may have unsubscribed", async () => {
  jest.mocked(emailKnown).mockReturnValue(Effect.succeed(true));
  await launch();
  expect(added()).toEqual([]);
});

it("subscribes an address the account changed to", async () => {
  await launch();
  await launch("new@example.com");
  expect(added()).toEqual(["ana@example.com", "new@example.com"]);
});

it("subscribes nothing when it cannot ask, and asks again next launch", async () => {
  jest.mocked(emailKnown).mockReturnValueOnce(Effect.die(new Error("offline")));
  await launch();
  expect(added()).toEqual([]);
  await launch();
  expect(added()).toEqual(["ana@example.com"]);
});

it("subscribes nothing for an account that left while it asked", async () => {
  await launch(undefined, () => false);
  expect(added()).toEqual([]);
  await launch();
  expect(added()).toEqual(["ana@example.com"]);
});
