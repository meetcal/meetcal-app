import AsyncStorage from "@react-native-async-storage/async-storage";
import React from "react";
import { act, type ReactTestRenderer } from "react-test-renderer";

import SignInScreen from "@/app/(auth)/sign-in";
import { SIGN_UP_AGREEMENT } from "@/components/auth/SignUpAgreement";
import { ThemedText } from "@/components/ui/ThemedText";
import { POLICY_ACCEPTANCES_KEY } from "@/lib/policy-acceptance";
import { showToast } from "@/lib/toast";
import { flushEffects } from "@/test-support/async";
import { renderTree } from "@/test-support/render";
import { openWebLink } from "@/utils/openWebLink";

jest.mock("@clerk/expo", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: false, userId: null }) }));
const mockModes: string[] = [];
jest.mock("@clerk/expo/native-components", () => ({
  AuthView: ({ mode }: { mode: string }) => {
    mockModes.push(mode);
    return null;
  },
}));
jest.mock("expo-router", () => ({ router: {}, useLocalSearchParams: () => ({}) }));
jest.mock("@/hooks/useScreenInsets", () => ({ useScreenHorizontalInsets: () => ({ paddingLeft: 0, paddingRight: 0 }) }));
jest.mock("@/lib/toast", () => ({ showToast: jest.fn() }));
jest.mock("@/utils/openWebLink", () => ({ openWebLink: jest.fn() }));

let screen: ReactTestRenderer;
const control = (testID: string) => screen.root.findAll((node) => node.props.testID === testID && typeof node.props.onPress === "function")[0];
const press = async (testID: string) => {
  await act(async () => control(testID)?.props.onPress());
  await flushEffects();
};
const shownText = (node: React.ReactNode): string =>
  React.Children.toArray(node)
    .map((child) => {
      if (!React.isValidElement<{ policy?: string }>(child)) return String(child);
      return child.props.policy === "terms" ? "MeetCal Terms of Use" : "MeetCal Privacy Policy";
    })
    .join("");
const stored = async (): Promise<unknown> => JSON.parse((await AsyncStorage.getItem(POLICY_ACCEPTANCES_KEY)) ?? "[]");

beforeEach(async () => {
  await AsyncStorage.clear();
  mockModes.length = 0;
  jest.clearAllMocks();
  screen = renderTree(<SignInScreen />);
  await flushEffects();
});
afterEach(() => {
  act(() => screen.unmount());
  jest.restoreAllMocks();
});

const isLocked = () => control("sign-in-locked") !== undefined;

it("opens with the agreement unchecked and every way to sign in locked", () => {
  expect(new Set(mockModes)).toEqual(new Set(["signInOrUp"]));
  expect(control("sign-up-agreement")?.props.accessibilityState).toEqual({ checked: false });
  expect(isLocked()).toBe(true);
});

it("states the agreement and links both policies", () => {
  expect(SIGN_UP_AGREEMENT).toBe(
    "By creating an account, I agree to the MeetCal Terms of Use and acknowledge the MeetCal Privacy Policy.",
  );
  expect(screen.root.findAllByType(ThemedText).map(({ props }) => shownText(props.children))).toContain(SIGN_UP_AGREEMENT);
  for (const link of screen.root.findAll((node) => String(node.type) === "Text" && node.props.accessibilityRole === "link")) {
    act(() => {
      void (link.props.onPress?.() ?? link.props.onClick?.());
    });
  }
  expect(jest.mocked(openWebLink).mock.calls.flat()).toEqual(["https://meetcal.app/terms", "https://meetcal.app/privacy"]);
});

it("says what is missing when someone tries to sign in first", async () => {
  await press("sign-in-locked");
  expect(showToast).toHaveBeenCalledWith({ type: "info", message: "Check the box below to continue." });
  expect(isLocked()).toBe(true);
  expect(await stored()).toEqual([]);
});

it("keeps the time of the agreement, then unlocks the same screen", async () => {
  jest.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
  await press("sign-up-agreement");
  expect(isLocked()).toBe(false);
  expect(new Set(mockModes)).toEqual(new Set(["signInOrUp"]));
  expect(await stored()).toEqual([{ acceptedAt: 1_800_000_000_000, userId: null }]);
});

it("forgets the agreement and locks again when it is unchecked", async () => {
  await press("sign-up-agreement");
  await press("sign-up-agreement");
  expect(isLocked()).toBe(true);
  expect(await stored()).toEqual([]);
});

it("stays locked and says so when the agreement cannot be stored", async () => {
  jest.spyOn(console, "error").mockImplementation(() => {});
  jest.spyOn(AsyncStorage, "setItem").mockRejectedValueOnce(new Error("disk full"));
  await press("sign-up-agreement");
  expect(isLocked()).toBe(true);
  expect(showToast).toHaveBeenCalledWith({ type: "error", message: "Couldn't save your agreement. Please try again." });
});
