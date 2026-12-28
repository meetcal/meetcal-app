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

it("opens where no account can be created, with the agreement unchecked", () => {
  expect(new Set(mockModes)).toEqual(new Set(["signIn"]));
  expect(control("sign-up-agreement")?.props.accessibilityState).toEqual({ checked: false });
  expect(control("create-account")?.props.disabled).toBe(true);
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

it("does not start sign-up without the agreement", async () => {
  await press("create-account");
  expect(mockModes).not.toContain("signUp");
  expect(await stored()).toEqual([]);
});

it("keeps the time of the agreement, then shows sign-up", async () => {
  jest.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
  await press("sign-up-agreement");
  await press("create-account");
  expect(mockModes.at(-1)).toBe("signUp");
  expect(await stored()).toEqual([{ acceptedAt: 1_800_000_000_000, userId: null }]);
});

it("forgets the agreement and unchecks it on the way back to sign-in", async () => {
  await press("sign-up-agreement");
  await press("create-account");
  await press("back-to-sign-in");
  expect(mockModes.at(-1)).toBe("signIn");
  expect(control("create-account")?.props.disabled).toBe(true);
  expect(await stored()).toEqual([]);
});

it("stays on sign-in and says so when the agreement cannot be stored", async () => {
  jest.spyOn(console, "error").mockImplementation(() => {});
  jest.spyOn(AsyncStorage, "setItem").mockRejectedValueOnce(new Error("disk full"));
  await press("sign-up-agreement");
  await press("create-account");
  expect(mockModes).not.toContain("signUp");
  expect(showToast).toHaveBeenCalledWith({ type: "error", message: "Couldn't save your agreement. Please try again." });
});
