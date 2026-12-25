import React from "react";
import { Switch } from "react-native";
import { act, type ReactTestRenderer } from "react-test-renderer";
import { AutoUnsaveSetting } from "@/components/profile/AutoUnsaveSetting";
import { fetchUserPreferences, patchAutoUnsavePreference } from "@/lib/api/user-preferences-api";
import { type SubscriptionAnswer, subscriptionAnswer } from "@/test-support/subscription-answer";
import { itemAt } from "@/test-support/checked-access";
import { flushEffects } from "@/test-support/async";
import { renderTree } from "@/test-support/render";

jest.mock("@/lib/toast", () => ({ showToast: jest.fn() }));
const mockRequireAuth = jest.fn(() => true);
jest.mock("@/hooks/useAuthGuard", () => ({ useAuthGuard: () => ({ requireAuth: mockRequireAuth }) }));
const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
let mockSubscription: SubscriptionAnswer;
jest.mock("@/contexts/SubscriptionContext", () => ({ useSubscription: () => mockSubscription }));
jest.mock("@clerk/expo", () => {
  const user = { id: "user_1" };
  const getToken = async () => "token";
  return {
    useUser: () => ({ user }),
    useAuth: () => ({ getToken }),
  };
});
jest.mock("@/lib/api/user-preferences-api", () => ({
  fetchUserPreferences: jest.fn(),
  patchAutoUnsavePreference: jest.fn(),
}));

const mockFetchPreferences = fetchUserPreferences as jest.MockedFunction<
  typeof fetchUserPreferences
>;
const mockPatch = patchAutoUnsavePreference as jest.MockedFunction<
  typeof patchAutoUnsavePreference
>;

async function mount(access: Parameters<typeof subscriptionAnswer>[0], stored: boolean): Promise<ReactTestRenderer> {
  mockFetchPreferences.mockResolvedValue({ auto_unsave_started_sessions: stored } as never);
  mockSubscription = subscriptionAnswer(access);
  const renderer = renderTree(<AutoUnsaveSetting />);
  await flushEffects();
  return renderer;
}

const theSwitch = (renderer: ReactTestRenderer) => renderer.root.findByType(Switch);

beforeEach(() => {
  jest.clearAllMocks();
  mockPatch.mockImplementation(async (_token, value) => ({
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
    expect(mockPatch).toHaveBeenCalledWith("token", false);
    expect(theSwitch(renderer).props.value).toBe(false);
  });

  it("allows turning it off while the subscription can't be confirmed", async () => {
    const renderer = await mount("unknown", true);

    await act(async () => {
      theSwitch(renderer).props.onValueChange(false);
    });
    await flushEffects();

    expect(mockPatch).toHaveBeenCalledWith("token", false);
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
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it("sends one PATCH at a time, so a second quick tap cannot race the first", async () => {
    let answer!: (value: never) => void;
    mockPatch.mockImplementationOnce(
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

    expect(mockPatch).toHaveBeenCalledTimes(1);
    expect(theSwitch(renderer).props.disabled).toBe(true);

    await act(async () => {
      answer({ auto_unsave_started_sessions: true } as never);
    });
    await flushEffects();

    expect(theSwitch(renderer).props.value).toBe(true);
    expect(theSwitch(renderer).props.disabled).toBe(false);
  });
});
