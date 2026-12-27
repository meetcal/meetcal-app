import React from "react";
import { Switch } from "react-native";
import { act, type ReactTestRenderer } from "react-test-renderer";
import { AutoUnsaveSetting } from "@/components/profile/AutoUnsaveSetting";
import { mockFetchUserPreferences, mockPatchAutoUnsave } from "@/test-support/mocked-user-preferences";
import { type SubscriptionAnswer, subscriptionAnswer } from "@/test-support/subscription-answer";
import { showToast } from "@/lib/toast";
import { itemAt } from "@/test-support/checked-access";
import { flushEffects } from "@/test-support/async";
import { renderTree } from "@/test-support/render";

const mockGetToken = jest.fn(async (): Promise<string | null> => "token");
jest.mock("@/lib/toast", () => ({ showToast: jest.fn() }));
const mockRequireAuth = jest.fn(() => true);
jest.mock("@/hooks/useAuthGuard", () => ({ useAuthGuard: () => ({ requireAuth: mockRequireAuth }) }));
const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
let mockSubscription: SubscriptionAnswer;
jest.mock("@/contexts/SubscriptionContext", () => ({ useSubscription: () => mockSubscription }));
jest.mock("@clerk/expo", () => {
  const user = { id: "user_1" };
  const getToken = () => mockGetToken();
  return {
    useUser: () => ({ user }),
    useAuth: () => ({ getToken }),
  };
});
jest.mock("@/lib/api/user-preferences-api", () => jest.requireActual<typeof import("@/test-support/mocked-user-preferences")>("@/test-support/mocked-user-preferences").mockedUserPreferencesApi);

async function mount(access: Parameters<typeof subscriptionAnswer>[0], stored: boolean): Promise<ReactTestRenderer> {
  mockFetchUserPreferences.mockResolvedValue({ auto_unsave_started_sessions: stored } as never);
  mockSubscription = subscriptionAnswer(access);
  const renderer = renderTree(<AutoUnsaveSetting />);
  await flushEffects();
  return renderer;
}

const theSwitch = (renderer: ReactTestRenderer) => renderer.root.findByType(Switch);

beforeEach(() => {
  jest.clearAllMocks();
  mockPatchAutoUnsave.mockImplementation(async (_token, value) => ({
    auto_unsave_started_sessions: value,
  }) as never);
});

describe("AutoUnsaveSetting", () => {
  it("shows a lapsed user the setting still on, and lets them turn it off", async () => {
    const renderer = await mount("denied", true);

    expect(theSwitch(renderer).props.value).toBe(true);
    expect(theSwitch(renderer).props.disabled).toBe(false);
    expect(JSON.stringify(renderer.toJSON())).toContain("Paused while you're not subscribed");

    await act(async () => {
      theSwitch(renderer).props.onValueChange(false);
    });
    await flushEffects();

    expect(mockPush).not.toHaveBeenCalled();
    expect(mockPatchAutoUnsave).toHaveBeenCalledWith("token", false);
    expect(theSwitch(renderer).props.value).toBe(false);
  });

  it("allows turning it off while the subscription can't be confirmed", async () => {
    const renderer = await mount("unknown", true);

    await act(async () => {
      theSwitch(renderer).props.onValueChange(false);
    });
    await flushEffects();

    expect(mockPatchAutoUnsave).toHaveBeenCalledWith("token", false);
  });

  it("still sends a non-subscriber to the paywall to turn it on", async () => {
    const renderer = await mount("denied", false);

    expect(theSwitch(renderer).props.value).toBe(false);
    expect(theSwitch(renderer).props.disabled).toBe(true);
    const row = itemAt(renderer.root.findAll(
      (node) => typeof node.props.onPress === "function" && node.props.disabled === false,
    ), 0);
    await act(async () => {
      row.props.onPress();
    });
    await flushEffects();

    expect(mockPush).toHaveBeenCalledWith(
      expect.objectContaining({ pathname: "/shared-screens/paywall" }),
    );
    expect(mockPatchAutoUnsave).not.toHaveBeenCalled();
  });

  it("sends one PATCH at a time, so a second quick tap cannot race the first", async () => {
    let answer!: (value: never) => void;
    mockPatchAutoUnsave.mockImplementationOnce(
      () => new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const renderer = await mount("granted", false);

    await act(async () => {
      theSwitch(renderer).props.onValueChange(true);
      theSwitch(renderer).props.onValueChange(false);
    });
    await flushEffects();

    expect(mockPatchAutoUnsave).toHaveBeenCalledTimes(1);
    expect(theSwitch(renderer).props.disabled).toBe(true);

    await act(async () => {
      answer({ auto_unsave_started_sessions: true } as never);
    });
    await flushEffects();

    expect(theSwitch(renderer).props.value).toBe(true);
    expect(theSwitch(renderer).props.disabled).toBe(false);
  });

  it.each(["the read fails", "Clerk has no token", "the answer hits a bug"])("shows that the setting could not be loaded when %s", async (why) => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    if (why === "the read fails") mockFetchUserPreferences.mockRejectedValueOnce(new Error("offline"));
    else if (why === "Clerk has no token") mockGetToken.mockResolvedValueOnce(null);
    else mockFetchUserPreferences.mockResolvedValueOnce(null as never);
    mockSubscription = subscriptionAnswer("granted");
    const renderer = renderTree(<AutoUnsaveSetting />);
    await flushEffects();
    expect(JSON.stringify(renderer.toJSON())).toContain("Couldn't load this setting");
    expect(theSwitch(renderer).props.disabled).toBe(true);
    expect(warn).toHaveBeenCalledWith("Failed to load auto-unsave preference:", expect.any(Error));
  });

  it("shows what the server stored, not what was asked", async () => {
    mockPatchAutoUnsave.mockResolvedValueOnce({ auto_unsave_started_sessions: false });
    const renderer = await mount("granted", false);
    await act(async () => theSwitch(renderer).props.onValueChange(true));
    await flushEffects();
    expect(theSwitch(renderer).props.value).toBe(false);
  });

  it("puts the switch back after a bug in reading the answer", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    mockPatchAutoUnsave.mockResolvedValueOnce(null as never);
    const renderer = await mount("granted", false);
    await act(async () => theSwitch(renderer).props.onValueChange(true));
    await flushEffects();
    expect(theSwitch(renderer).props).toMatchObject({ value: false, disabled: false });
    expect(showToast).toHaveBeenCalledTimes(1);
  });

  it("puts the switch back and says so when the change is not saved, then takes another tap", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const failure = new Error("offline");
    mockPatchAutoUnsave.mockRejectedValueOnce(failure);
    const renderer = await mount("granted", false);
    await act(async () => theSwitch(renderer).props.onValueChange(true));
    await flushEffects();
    expect(theSwitch(renderer).props.value).toBe(false);
    expect(error).toHaveBeenCalledWith("Error updating auto-unsave setting:", failure);
    expect(showToast).toHaveBeenCalledWith({ type: "error", message: "Failed to update auto-remove setting. Please try again." });
    await act(async () => theSwitch(renderer).props.onValueChange(true));
    await flushEffects();
    expect(theSwitch(renderer).props.value).toBe(true);
  });

  it("leaves the screen alone when the read fails after it closed", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    warn.mockClear();
    let fail!: (reason: Error) => void;
    mockFetchUserPreferences.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    mockSubscription = subscriptionAnswer("granted");
    const renderer = renderTree(<AutoUnsaveSetting />);
    await flushEffects();
    await act(async () => renderer.unmount());
    fail(new Error("offline"));
    await flushEffects();
    expect(warn).not.toHaveBeenCalled();
  });
});
