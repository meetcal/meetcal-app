import AsyncStorage from "@react-native-async-storage/async-storage";
import React from "react";
import { Alert, Text } from "react-native";
import { act, type ReactTestRenderer } from "react-test-renderer";

import { AccountAgeGate } from "@/components/legal/AccountAgeGate";
import { accountAgeKnown, deviceAgeKnown } from "@/lib/known-age";
import { forgetKnownAge } from "@/test-support/known-age";

import { flushEffects } from "@/test-support/async";
import { readFromProject } from "@/test-support/project-files";
import { renderTree } from "@/test-support/render";
import * as copy from "@/lib/under-13-copy";
import { openWebLink } from "@/utils/openWebLink";

const mockSignOut = jest.fn(async () => {});
const mockClerk = { user: null as { id: string } | null };
jest.mock("@clerk/expo", () => ({
  useAuth: () => ({ isSignedIn: mockClerk.user !== null }),
  useUser: () => mockClerk,
  useClerk: () => ({ signOut: mockSignOut }),
}));
jest.mock("@clerk/expo/native-components", () => ({ UserProfileView: () => null }));
jest.mock("expo-secure-store", () => ({ setItemAsync: jest.fn(async () => {}), getItemAsync: jest.fn(async () => null), deleteItemAsync: jest.fn(async () => {}) }));
const mockDismissTo = jest.fn();
let mockPathname = "/";
jest.mock("expo-router", () => ({ usePathname: () => mockPathname, useRouter: () => ({ dismissTo: mockDismissTo }) }));
jest.mock("@/utils/openWebLink", () => ({ openWebLink: jest.fn() }));

let tree: ReactTestRenderer;
const app = () => (
  <AccountAgeGate>
    <Text>The App</Text>
  </AccountAgeGate>
);
const show = async () => {
  tree = renderTree(app());
  await flushEffects();
};
const isBlocked = () => tree.root.findAll((node) => node.props.testID === "account-age-block").length > 0;
const press = async (testID: string) => {
  await act(async () => tree.root.findAll((node) => node.props.testID === testID && typeof node.props.onPress === "function")[0]?.props.onPress());
  await flushEffects();
};

beforeEach(() => {
  jest.clearAllMocks();
  forgetKnownAge();
  mockClerk.user = { id: "ana" };
  mockPathname = "/";
});
afterEach(() => act(() => tree.unmount()));

it.each([null, "13to17"] as const)("leaves an account that is %s alone", async (group) => {
  accountAgeKnown("ana", group);
  await show();
  expect(isBlocked()).toBe(false);
});

it("lets a child under 13 browse without an account", async () => {
  mockClerk.user = null;
  deviceAgeKnown("under13");
  await show();
  expect(isBlocked()).toBe(false);
});

it("blocks an account as soon as its owner is known to be under 13, with each way out", async () => {
  await show();
  act(() => accountAgeKnown("ana", "under13"));
  expect(isBlocked()).toBe(true);
  expect(JSON.stringify(tree.toJSON())).toContain(copy.ACCOUNT_AGE_TITLE);

  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  await press("account-age-delete");
  expect(alert).toHaveBeenCalledTimes(1);
  await press("account-age-subscription");
  expect(jest.mocked(openWebLink).mock.calls[0]?.[0]).toContain("subscriptions");
  await press("account-age-sign-out");
  expect(mockSignOut).toHaveBeenCalledTimes(1);
});

it("clears the child's data from the phone once the account is deleted", async () => {
  await AsyncStorage.setItem("@saved_sessions_ana", "[]");
  accountAgeKnown("ana", "under13");
  await show();
  jest.spyOn(Alert, "alert").mockImplementation((_title, _message, buttons) => buttons?.find(({ text }) => text === "Continue")?.onPress?.());
  await press("account-age-delete");
  mockClerk.user = null;
  await act(async () => tree.update(app()));
  await flushEffects();
  expect(isBlocked()).toBe(false);
  expect(await AsyncStorage.getItem("@saved_sessions_ana")).toBeNull();
});

it("closes a paywall the block would leave open underneath", async () => {
  mockPathname = "/shared-screens/paywall";
  accountAgeKnown("ana", "under13");
  await show();
  expect(mockDismissTo).toHaveBeenCalledTimes(1);
});

it.each(Object.entries(copy).filter(([name]) => name !== "OPEN_TO_EVERYONE"))("says the same as the website: %s", (name, sentence) => {
  const website = readFromProject("web", "src/components/age_gate.rs");
  const [, shown] = new RegExp(`${name}: &str =\\s*"([^"]*)"`).exec(website) ?? [];
  expect(shown?.replaceAll("’", "'")).toBe(sentence);
});
