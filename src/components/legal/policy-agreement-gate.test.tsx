import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Effect from "effect/Effect";
import React from "react";
import { Text } from "react-native";
import { act, type ReactTestRenderer } from "react-test-renderer";

import { POLICY_AGREEMENT, PolicyAgreementGate } from "@/components/legal/PolicyAgreementGate";
import { policyAcceptanceDue, policyAcceptanceRecorded } from "@/lib/api/policy-acceptances-api";
import { confirmRevenueCatIdentity, recordPremiumIntent, resetPremiumIntentState } from "@/lib/premium-intent";
import { showToast } from "@/lib/toast";
import { appStateChanges } from "@/test-support/app-state";
import { flushEffects } from "@/test-support/async";
import { renderTree } from "@/test-support/render";
import { openWebLink } from "@/utils/openWebLink";

const mockSignOut = jest.fn(async () => {});
const mockClerk = { user: null as { id: string; createdAt: Date } | null };
jest.mock("@clerk/expo", () => ({
  useAuth: () => ({ getToken: async () => "clerk-token" }),
  useUser: () => mockClerk,
  useClerk: () => ({ signOut: mockSignOut }),
}));
const mockDismissTo = jest.fn();
const mockPush = jest.fn();
let mockPathname = "/";
jest.mock("expo-router", () => ({
  router: { push: (href: unknown) => mockPush(href) },
  usePathname: () => mockPathname,
  useRouter: () => ({ dismissTo: mockDismissTo }),
}));
jest.mock("@/lib/api/policy-acceptances-api", () => ({ policyAcceptanceDue: jest.fn(), policyAcceptanceRecorded: jest.fn() }));
jest.mock("@/lib/networkUtils", () => ({ ...jest.requireActual<typeof import("@/lib/networkUtils")>("@/lib/networkUtils"), onReconnect: () => () => {} }));
jest.mock("@/lib/toast", () => ({ showToast: jest.fn() }));
jest.mock("@/utils/openWebLink", () => ({ openWebLink: jest.fn() }));

const CREATED = Date.UTC(2027, 0, 5);
let isRecorded: boolean;
let tree: ReactTestRenderer;
let changeAppState: ReturnType<typeof appStateChanges>;

const app = () => (
  <PolicyAgreementGate>
    <Text>The App</Text>
  </PolicyAgreementGate>
);
const control = (testID: string) => tree.root.findAll((node) => node.props.testID === testID && typeof node.props.onPress === "function")[0];
const isAsking = () => control("policy-agreement-box") !== undefined;
const press = async (testID: string) => {
  await act(async () => control(testID)?.props.onPress());
  await flushEffects();
};
const signedInAs = async (id: string | null) => {
  mockClerk.user = id === null ? null : { id, createdAt: new Date(CREATED) };
  act(() => tree.update(app()));
  await flushEffects();
};
const texts = (node: ReactTestRenderer["root"]): string => node.children.map((child) => (typeof child === "string" ? child : texts(child))).join("");

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.clearAllMocks();
  isRecorded = false;
  mockPathname = "/";
  resetPremiumIntentState();
  jest.mocked(policyAcceptanceDue).mockImplementation(() => Effect.sync(() => !isRecorded));
  jest.mocked(policyAcceptanceRecorded).mockImplementation(() => Effect.sync(() => void (isRecorded = true)));
  changeAppState = appStateChanges();
  mockClerk.user = null;
  tree = renderTree(app());
  await flushEffects();
});
afterEach(() => {
  act(() => tree.unmount());
  jest.restoreAllMocks();
});

it("asks nothing of a signed-out user or an account that owes no agreement", async () => {
  expect(isAsking()).toBe(false);
  expect(policyAcceptanceDue).not.toHaveBeenCalled();
  isRecorded = true;
  await signedInAs("ana");
  expect(policyAcceptanceDue).toHaveBeenCalledWith("clerk-token", CREATED);
  expect(isAsking()).toBe(false);
});

it("states the agreement, links both policies and starts unchecked", async () => {
  await signedInAs("ana");
  const box = control("policy-agreement-box");
  expect(box?.props).toMatchObject({ accessibilityLabel: POLICY_AGREEMENT, accessibilityState: { checked: false } });
  expect(texts(tree.root)).toContain(POLICY_AGREEMENT);
  const links = tree.root.findAll((node) => node.type === Text && node.props.accessibilityRole === "link");
  links.forEach((link) => link.props.onPress());
  expect(jest.mocked(openWebLink).mock.calls).toEqual([["https://meetcal.app/terms"], ["https://meetcal.app/privacy"]]);
});

it("says what is missing when Continue is tapped with the box unchecked", async () => {
  await signedInAs("ana");
  await press("policy-agreement-continue");
  expect(texts(tree.root)).toContain("Check the box to continue.");
  expect(policyAcceptanceRecorded).not.toHaveBeenCalled();
  expect(isAsking()).toBe(true);
  await press("policy-agreement-box");
  expect(texts(tree.root)).not.toContain("Check the box to continue.");
});

it("records the time of the agreement and does not ask again", async () => {
  await signedInAs("ana");
  jest.spyOn(Date, "now").mockReturnValue(CREATED + 1_000);
  await press("policy-agreement-box");
  await press("policy-agreement-continue");
  expect(policyAcceptanceRecorded).toHaveBeenCalledWith("clerk-token", CREATED + 1_000);
  expect(isAsking()).toBe(false);
  changeAppState("active");
  await flushEffects();
  expect(isAsking()).toBe(false);
});

it("keeps asking when the agreement can be neither stored nor sent", async () => {
  jest.spyOn(console, "error").mockImplementation(() => {});
  await signedInAs("ana");
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.spyOn(AsyncStorage, "setItem").mockRejectedValueOnce(new Error("disk full"));
  jest.mocked(policyAcceptanceRecorded).mockImplementation(() => Effect.fail(new Error("offline") as never));
  await press("policy-agreement-box");
  await press("policy-agreement-continue");
  expect(isAsking()).toBe(true);
  expect(showToast).toHaveBeenCalledWith({ type: "error", message: "Couldn't save your agreement. Please try again." });
});

it("keeps asking after a return to the app without a connection", async () => {
  jest.spyOn(console, "warn").mockImplementation(() => {});
  await signedInAs("ana");
  jest.mocked(policyAcceptanceDue).mockImplementation(() => Effect.fail(new Error("offline") as never));
  changeAppState("active");
  await flushEffects();
  expect(isAsking()).toBe(true);
});

it("lets the user sign out instead", async () => {
  await signedInAs("ana");
  await press("policy-agreement-sign-out");
  expect(mockSignOut).toHaveBeenCalledTimes(1);
  await signedInAs(null);
  expect(isAsking()).toBe(false);
});

const serverIsDown = () => {
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.mocked(policyAcceptanceDue).mockImplementation(() => Effect.fail(new Error("server error") as never));
};

it("asks again by itself after the server fails", async () => {
  jest.useFakeTimers();
  try {
    jest.mocked(policyAcceptanceDue).mockImplementationOnce(() => Effect.fail(new Error("server error") as never));
    jest.spyOn(console, "warn").mockImplementation(() => {});
    mockClerk.user = { id: "ana", createdAt: new Date(CREATED) };
    act(() => tree.update(app()));
    await act(() => jest.advanceTimersByTimeAsync(4_000));
    expect(isAsking()).toBe(false);
    await act(() => jest.advanceTimersByTimeAsync(2_000));
    expect(isAsking()).toBe(true);
  } finally {
    jest.useRealTimers();
  }
});

it("still asks after the app is closed and opened without a connection", async () => {
  await signedInAs("ana");
  act(() => tree.unmount());
  serverIsDown();
  tree = renderTree(app());
  await flushEffects();
  expect(isAsking()).toBe(true);
});

it("leaves the next account alone when the one before it agreed as it left", async () => {
  await signedInAs("ana");
  await press("policy-agreement-box");
  const agree = control("policy-agreement-continue")?.props.onPress;
  mockClerk.user = { id: "bo", createdAt: new Date(CREATED) };
  act(() => {
    agree();
    tree.update(app());
  });
  await flushEffects();
  expect(isAsking()).toBe(true);
  expect(policyAcceptanceRecorded).not.toHaveBeenCalled();
});

describe("a sign-up from a premium feature", () => {
  const paywall = { pathname: "/shared-screens/paywall", params: { from: "/(tabs)", feature: "export-csv" } };
  const signUpFromExport = async () => {
    recordPremiumIntent({ userId: "ana", feature: "export-csv", from: "/(tabs)" });
    expect(confirmRevenueCatIdentity("ana", false)).toBeNull();
    await signedInAs("ana");
  };

  it("opens the paywall only after the agreement", async () => {
    await signUpFromExport();
    expect(mockPush).not.toHaveBeenCalled();
    await press("policy-agreement-box");
    await press("policy-agreement-continue");
    expect(mockPush.mock.calls).toEqual([[paywall]]);
  });

  it("opens the paywall when the server cannot say, and never covers it", async () => {
    const answered = jest.mocked(policyAcceptanceDue).getMockImplementation();
    serverIsDown();
    await signUpFromExport();
    expect(mockPush.mock.calls).toEqual([[paywall]]);
    mockPathname = paywall.pathname;
    jest.mocked(policyAcceptanceDue).mockImplementation(answered);
    changeAppState("active");
    await flushEffects();
    expect(isAsking()).toBe(false);
    mockPathname = "/";
    act(() => tree.update(app()));
    expect(isAsking()).toBe(true);
  });
});
