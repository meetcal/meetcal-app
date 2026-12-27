import React from "react";
import { Text } from "react-native";
import { act, type ReactTestRenderer } from "react-test-renderer";
import PaywallScreen from "@/app/shared-screens/paywall";
import { PaywallView } from "@/components/paywall/PaywallView";
import { showToast } from "@/lib/toast";
import { itemAt } from "@/test-support/checked-access";
import { deferred, flushEffects } from "@/test-support/async";
import { renderTree } from "@/test-support/render";

jest.mock("@/hooks/useScreenInsets", () => ({
  useScreenHorizontalInsets: () => ({ paddingLeft: 0, paddingRight: 0 }),
}));
jest.mock("@/config/development", () => ({
  getSimulatedSubscriptionStatus: () => null,
}));
jest.mock("@/lib/toast", () => ({ showToast: jest.fn() }));
const mockShowToast = showToast as jest.MockedFunction<typeof showToast>;

const mockRecheck = jest.fn();
jest.mock("@/contexts/SubscriptionContext", () => ({
  useSubscription: () => ({ recheckSubscription: mockRecheck }),
}));

let mockIsOffline = false;
jest.mock("@/hooks/useIsOffline", () => ({
  useIsOffline: () => ({ isOffline: mockIsOffline, hasChecked: true }),
}));

let mockUser: { user: { id: string } | null; isLoaded: boolean } = {
  user: { id: "user_1" },
  isLoaded: true,
};
jest.mock("@clerk/expo", () => ({ useUser: () => mockUser }));

const mockRouter = {
  dismissTo: jest.fn(),
  replace: jest.fn(),
  back: jest.fn(),
  canGoBack: jest.fn(() => true),
};
let mockParams: { from?: string; feature?: string } = {};
let mockScreenOptions: Record<string, unknown>[] = [];
jest.mock("expo-router", () => ({
  Stack: {
    Screen: ({ options }: { options: Record<string, unknown> }) => {
      mockScreenOptions.push(options);
      return null;
    },
  },
  useRouter: () => mockRouter,
  useLocalSearchParams: () => mockParams,
}));

const mockGetOfferings = jest.fn();
jest.mock("react-native-purchases", () => ({
  __esModule: true,
  default: { getOfferings: () => mockGetOfferings() },
}));

type PaywallProps = {
  options: { offering: unknown };
  onPurchaseCompleted: (event: { customerInfo: unknown }) => void;
  onRestoreCompleted: (event: { customerInfo: unknown }) => void;
  onDismiss: () => void;
};
const mockPaywallProps: PaywallProps[] = [];
jest.mock("react-native-purchases-ui", () => ({
  __esModule: true,
  default: {
    Paywall: (props: PaywallProps) => {
      mockPaywallProps.push(props);
      return null;
    },
  },
}));

const CURRENT = { identifier: "default" };
const EXPERIMENT = { identifier: "new image test" };

function customerInfo(subscribed: boolean) {
  return {
    entitlements: {
      active: subscribed ? { Subscriptions: { productIdentifier: "meetcal_quarterly" } } : {},
    },
  };
}

async function mount(element: React.ReactElement = <PaywallScreen />): Promise<ReactTestRenderer> {
  const renderer = renderTree(element);
  await flushEffects();
  return renderer;
}

function texts(renderer: ReactTestRenderer): string[] {
  return renderer.root.findAllByType(Text).map((node) => String(node.props.children));
}

async function pressTryAgain(renderer: ReactTestRenderer): Promise<void> {
  const target = itemAt(renderer.root.findAll(
    (node) =>
      typeof node.props.onPress === "function" &&
      node.findAllByType(Text).some((text) => text.props.children === "Try Again"),
  ), 0);
  await act(async () => {
    target.props.onPress();
  });
  await flushEffects();
}

function lastPaywall(): PaywallProps {
  const props = mockPaywallProps.at(-1);
  if (!props) throw new Error("Paywall not rendered");
  return props;
}

describe("PaywallScreen", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, "error").mockImplementation(() => {});
    jest.spyOn(console, "log").mockImplementation(() => {});
    mockPaywallProps.length = 0;
    mockScreenOptions = [];
    mockIsOffline = false;
    mockUser = { user: { id: "user_1" }, isLoaded: true };
    mockParams = { from: "/shared-screens/schedule-details", feature: "qualifying-totals" };
    mockRouter.canGoBack.mockReturnValue(true);
    mockGetOfferings.mockResolvedValue({
      current: CURRENT,
      all: { default: CURRENT, "new image test": EXPERIMENT },
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("shows an error with Try Again when offerings fail, and recovers on retry", async () => {
    mockGetOfferings.mockRejectedValueOnce(new Error("rc down"));
    const renderer = await mount();

    expect(mockPaywallProps).toEqual([]);
    expect(texts(renderer)).toContain("Couldn't Load Plans");

    await pressTryAgain(renderer);

    expect(mockGetOfferings).toHaveBeenCalledTimes(2);
    expect(lastPaywall().options.offering).toBe(CURRENT);
  });

  it.each([
    ["routed", <PaywallScreen key="routed" />],
    ["inline", <PaywallView
      key="inline" from="/comp-data/records" feature="records"
      inline
    />],
  ])("%s: loading and failing, shows a header with Back; ready, hides it", async (_mode, element) => {
    let rejectOfferings!: (error: Error) => void;
    mockGetOfferings.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        rejectOfferings = reject;
      }),
    );
    const renderer = await mount(element);

    expect(mockScreenOptions.at(-1)).toMatchObject({
      headerShown: true,
      title: "Premium Features",
      headerBackTitle: "Back",
    });
    expect(
      mockScreenOptions.every((options) => options.headerTitle === undefined),
    ).toBe(true);

    await act(async () => {
      rejectOfferings(new Error("rc down"));
    });
    await flushEffects();
    expect(texts(renderer)).toContain("Couldn't Load Plans");
    expect(mockScreenOptions.at(-1)).toMatchObject({ headerShown: true });

    await pressTryAgain(renderer);
    expect(lastPaywall().options.offering).toBe(CURRENT);
    expect(mockScreenOptions.at(-1)).toEqual({ headerShown: false });
  });

  it("ignores plans that arrive for the account that was signed in before", async () => {
    const earlier = deferred<{ current: null }>();
    mockGetOfferings.mockReturnValueOnce(earlier.promise);
    const renderer = await mount(<PaywallScreen />);

    mockUser = { user: { id: "user_2" }, isLoaded: true };
    act(() => renderer.update(<PaywallScreen />));
    await flushEffects();
    expect(lastPaywall().options.offering).toBe(CURRENT);

    earlier.resolve({ current: null });
    await flushEffects();
    expect(texts(renderer)).toEqual([]);
  });

  it("replaces the title a premium screen set before its entitlement lapsed", async () => {
    mockGetOfferings.mockRejectedValue(new Error("rc down"));
    const renderer = await mount(
      <PaywallView from="/shared-screens/athlete-results" feature="athlete-results" inline />,
    );
    expect(texts(renderer)).toContain("Couldn't Load Plans");

    const merged: Record<string, unknown> = Object.assign(
      { headerShown: true, headerTitle: "Jane Doe" },
      ...mockScreenOptions,
    );
    expect(merged.headerTitle).toBeUndefined();
    expect(merged.title).toBe("Premium Features");
  });

  it("inline and signed out, signs in back to the gated screen without queueing a second paywall", async () => {
    mockUser = { user: null, isLoaded: true };
    await mount(
      <PaywallView
        from="/shared-screens/athlete-results?name=Jane%20Doe"
        feature="athlete-results"
        inline
      />,
    );

    expect(mockRouter.replace).toHaveBeenCalledWith({
      pathname: "/(auth)/sign-in",
      params: { from: "/shared-screens/athlete-results?name=Jane%2520Doe", feature: "subscription" },
    });
  });

  it("says when there is no current offering", async () => {
    mockGetOfferings.mockResolvedValue({ current: null, all: {} });
    const renderer = await mount();
    expect(texts(renderer)).toContain("No Plans Available");
  });

  it("offline, says so instead of spinning while Clerk cannot load", async () => {
    mockIsOffline = true;
    mockUser = { user: null, isLoaded: false };
    const renderer = await mount();

    expect(texts(renderer)).toContain("You're Offline");
    expect(mockGetOfferings).not.toHaveBeenCalled();
    expect(mockRouter.replace).not.toHaveBeenCalled();

    await pressTryAgain(renderer);
    expect(mockShowToast).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringMatching(/Connect to the internet/) }),
    );
  });

  it.each(["onPurchaseCompleted", "onRestoreCompleted"] as const)("routed: rechecks the current account before returning after %s", async (event) => {
    await mount();
    act(() => lastPaywall()[event]({ customerInfo: customerInfo(true) }));
    expect(mockRecheck).toHaveBeenCalledTimes(1);
    expect(mockRouter.dismissTo).toHaveBeenCalledWith("/shared-screens/schedule-details");
  });

  it("inline: leaves navigation alone after a purchase so the gate re-renders", async () => {
    await mount(<PaywallView from="/(tabs)/records" feature="records" inline />);
    act(() => lastPaywall().onPurchaseCompleted({ customerInfo: customerInfo(true) }));
    expect(mockRouter.dismissTo).not.toHaveBeenCalled();
    expect(mockRouter.back).not.toHaveBeenCalled();
    expect(mockRouter.replace).not.toHaveBeenCalled();
    expect(mockRecheck).toHaveBeenCalledTimes(1);
  });

  it("inline: closing leaves the gated screen", async () => {
    await mount(<PaywallView from="/(tabs)/records" feature="records" inline />);
    act(() => lastPaywall().onDismiss());
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
    expect(mockRouter.dismissTo).not.toHaveBeenCalled();
  });

  it("says so and stays when a restore finds no subscription", async () => {
    await mount();
    act(() => lastPaywall().onRestoreCompleted({ customerInfo: customerInfo(false) }));
    expect(mockShowToast).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringMatching(/No active subscription/) }),
    );
    expect(mockRouter.dismissTo).not.toHaveBeenCalled();
    expect(mockRouter.back).not.toHaveBeenCalled();
  });
});
