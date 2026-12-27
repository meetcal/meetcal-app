import React from "react";
import { Alert, Switch } from "react-native";
import { act, type ReactTestRenderer } from "react-test-renderer";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { AutoUnsaveSetting } from "@/components/profile/AutoUnsaveSetting";
import { NotificationSettings } from "@/components/profile/NotificationSettings";
import type { PremiumAccess } from "@/lib/premium-access";
import { SUBSCRIPTION_UNCHECKED_MESSAGE } from "@/lib/subscription-unchecked";
import { showToast } from "@/lib/toast";
import { flushEffects } from "@/test-support/async";
import { itemAt } from "@/test-support/checked-access";
import { renderTree } from "@/test-support/render";
import { type SubscriptionAnswer, subscriptionAnswer } from "@/test-support/subscription-answer";

jest.mock("@/lib/toast", () => ({ showToast: jest.fn() }));
jest.mock("@/hooks/useAuthGuard", () => ({ useAuthGuard: () => ({ requireAuth: () => true }) }));
const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
let mockSubscription: SubscriptionAnswer;
jest.mock("@/contexts/SubscriptionContext", () => ({ useSubscription: () => mockSubscription }));
jest.mock("@clerk/expo", () => {
  const user = { id: "user_1" };
  const getToken = async () => "token";
  return { useUser: () => ({ user }), useAuth: () => ({ getToken }) };
});
jest.mock("@/lib/api/user-preferences-api", () => jest.requireActual<typeof import("@/test-support/mocked-user-preferences")>("@/test-support/mocked-user-preferences").mockedUserPreferencesApi);
jest.mock("expo-notifications", () => ({
  AndroidImportance: { MAX: 5 },
  setNotificationHandler: jest.fn(),
  getPermissionsAsync: jest.fn(async () => ({ status: "granted" })),
  getExactAlarmPermissionsAsync: jest.fn(async () => ({ granted: true })),
}));

const SWITCHES = [
  { name: "session reminders", Setting: NotificationSettings, feature: "session-reminders" },
  { name: "auto-remove", Setting: AutoUnsaveSetting, feature: "auto-unsave-started-sessions" },
];

async function tapLockedRow(Setting: React.ComponentType, access: PremiumAccess): Promise<ReactTestRenderer> {
  mockSubscription = subscriptionAnswer(access);
  const tree = renderTree(<Setting />);
  await flushEffects();
  const row = itemAt(
    tree.root.findAll((node) => typeof node.props.onPress === "function" && node.props.disabled === false),
    0,
  );
  await act(async () => row.props.onPress());
  await flushEffects();
  return tree;
}

describe.each(SWITCHES)("the $name switch without a confirmed subscription", ({ Setting, feature }) => {
  beforeEach(async () => {
    jest.clearAllMocks();
    await AsyncStorage.clear();
    jest.spyOn(Alert, "alert").mockImplementation(() => {});
  });

  afterEach(() => jest.restoreAllMocks());

  it("opens the paywall at once for a free account", async () => {
    const tree = await tapLockedRow(Setting, "denied");

    expect(mockPush).toHaveBeenCalledWith({
      pathname: "/shared-screens/paywall",
      params: { from: "/schedule-toolbar/profile", feature },
    });
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(tree.root.findByType(Switch).props).toMatchObject({ value: false, disabled: true });
  });

  it.each([
    ["checking", "Checking your subscription. Try again in a moment."],
    ["unknown", SUBSCRIPTION_UNCHECKED_MESSAGE],
  ] as const)("says why it cannot answer while the subscription is %s", async (access, message) => {
    const tree = await tapLockedRow(Setting, access);

    expect(showToast).toHaveBeenCalledWith({ type: "info", message });
    expect(mockPush).not.toHaveBeenCalled();
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(tree.root.findByType(Switch).props).toMatchObject({ value: false, disabled: true });
  });
});
