import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import { OneSignal } from "react-native-onesignal";
import Purchases from "react-native-purchases";
import { dropAndRestoreConnection, networkListenerCount, setConnected } from "@/test-support/network";
import {
  SubscriptionProvider,
  useSubscription,
} from "@/contexts/SubscriptionContext";
import { deferred, flushEffects } from "@/test-support/async";

const mockSecureStore = new Map<string, string>();
jest.mock("expo-secure-store", () => ({
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockSecureStore.set(key, value);
  }),
  getItemAsync: jest.fn(async (key: string) => mockSecureStore.get(key) ?? null),
  deleteItemAsync: jest.fn(async (key: string) => {
    mockSecureStore.delete(key);
  }),
}));

type Auth = { isLoaded: boolean; userId: string | null };
let mockAuth: Auth;
let mockSetAuth: (next: Auth) => void;
jest.mock("@clerk/expo", () => ({
  useAuth: () => {
    const [auth, setAuth] = jest.requireActual<typeof React>("react").useState(mockAuth);
    mockSetAuth = setAuth;
    return auth;
  },
}));

jest.mock("react-native-purchases", () => ({
  __esModule: true,
  default: {
    getCustomerInfo: jest.fn(),
    addCustomerInfoUpdateListener: jest.fn(),
    removeCustomerInfoUpdateListener: jest.fn(),
    getAppUserID: jest.fn(async () => "rc_user"),
    restorePurchases: jest.fn(),
    isAnonymous: jest.fn(),
    logIn: jest.fn(),
    logOut: jest.fn(),
  },
}));

jest.mock("react-native-onesignal", () => ({
  OneSignal: {
    User: {
      getExternalId: jest.fn(async () => "rc_user"),
      addTags: jest.fn(),
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
    },
  },
}));

jest.mock("@/config/development", () => ({
  getSimulatedSubscriptionStatus: () => null,
  isOfflineModeSimulated: () => false,
}));

const mockGetCustomerInfo = Purchases.getCustomerInfo as jest.MockedFunction<
  typeof Purchases.getCustomerInfo
>;
const SECURE_KEY = "subscription_cache_v3";
const LEGACY_KEY = "subscription_cache_v2";
const REFRESH_DELAY_MS = 8000;
const DAY_MS = 24 * 60 * 60 * 1000;

type Value = ReturnType<typeof useSubscription>;

function customerInfo(productIdentifier: string | null) {
  return {
    entitlements: {
      active: productIdentifier ? { Subscriptions: { productIdentifier } } : {},
    },
  } as never;
}

let mountedProvider: ReactTestRenderer | null = null;

async function mountProvider(): Promise<{ current: Value }> {
  const ref = { current: null as unknown as Value };
  function Consumer() {
    ref.current = useSubscription();
    return null;
  }
  await act(async () => {
    mountedProvider = create(
      <SubscriptionProvider>
        <Consumer />
      </SubscriptionProvider>,
    );
  });
  await flushEffects();
  return ref;
}

async function runInitialRefresh(): Promise<void> {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(REFRESH_DELAY_MS);
  });
  await flushEffects();
}

async function reconnect(): Promise<void> {
  await act(async () => {
    dropAndRestoreConnection();
  });
  await flushEffects();
}

describe("SubscriptionProvider", () => {
  beforeEach(async () => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    jest.spyOn(console, "error").mockImplementation(() => {});
    jest.spyOn(console, "warn").mockImplementation(() => {});
    jest.spyOn(console, "log").mockImplementation(() => {});
    mockAuth = { isLoaded: false, userId: null };
    mockSecureStore.clear();
    await AsyncStorage.clear();
    setConnected(true);
    mockGetCustomerInfo.mockResolvedValue(customerInfo(null));
  });

  afterEach(() => {
    act(() => mountedProvider?.unmount());
    mountedProvider = null;
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it("renders from the SecureStore cache first, before any RevenueCat call", async () => {
    mockSecureStore.set(
      SECURE_KEY,
      JSON.stringify({ appUserId: "rc_user", isSubscribed: true, subscriptionType: "quarterly", timestamp: Date.now() }),
    );

    const value = await mountProvider();

    expect(value.current.isLoading).toBe(false);
    expect(value.current.isSubscribed).toBe(true);
    expect(value.current.subscriptionType).toBe("quarterly");
    await reconnect();
    expect(mockGetCustomerInfo).not.toHaveBeenCalled();
  });

  it("ignores a cached entitlement written for another RevenueCat user", async () => {
    mockSecureStore.set(
      SECURE_KEY,
      JSON.stringify({ appUserId: "someone_else", isSubscribed: true, subscriptionType: "lifetime", timestamp: Date.now() }),
    );

    const value = await mountProvider();

    expect(value.current.isSubscribed).not.toBe(true);
  });

  it("migrates a pre-SecureStore AsyncStorage entry and removes it", async () => {
    await AsyncStorage.setItem(
      LEGACY_KEY,
      JSON.stringify({ isSubscribed: true, subscriptionType: "lifetime", timestamp: Date.now() }),
    );

    const value = await mountProvider();

    expect(value.current.isSubscribed).toBe(true);
    expect(value.current.subscriptionType).toBe("lifetime");
    expect(JSON.parse(mockSecureStore.get(SECURE_KEY) ?? "null")).toMatchObject({
      isSubscribed: true,
      subscriptionType: "lifetime",
    });
    await expect(AsyncStorage.getItem(LEGACY_KEY)).resolves.toBeNull();
  });

  it.each(["{", "null", '{"isSubscribed":"yes","timestamp":1}', '{"isSubscribed":true}'])(
    "treats a malformed cache %s as no cache",
    async (raw) => {
      mockSecureStore.set(SECURE_KEY, raw);
      mockGetCustomerInfo.mockReturnValue(new Promise(() => {}));
      const value = await mountProvider();
      expect(value.current.isSubscribed).toBeNull();
      expect(value.current.subscriptionType).toBe("unknown");
      expect(value.current.isLoading).toBe(true);
    },
  );

  it("keeps an expired cache offline", async () => {
    setConnected(false);
    mockSecureStore.set(
      SECURE_KEY,
      JSON.stringify({
        appUserId: "rc_user",
        isSubscribed: true,
        subscriptionType: "quarterly",
        timestamp: Date.now() - 8 * DAY_MS,
      }),
    );

    const value = await mountProvider();
    expect(value.current.isSubscribed).toBe(true);

    await runInitialRefresh();

    expect(mockGetCustomerInfo).not.toHaveBeenCalled();
    expect(value.current.isSubscribed).toBe(true);
    expect(value.current.isLoading).toBe(false);
  });

  it("with no cache, takes RevenueCat's answer at once and writes it to SecureStore", async () => {
    mockGetCustomerInfo.mockResolvedValue(customerInfo("meetcal_lifetime"));

    const value = await mountProvider();

    expect(mockGetCustomerInfo).toHaveBeenCalledTimes(1);
    expect(value.current.isLoading).toBe(false);

    await runInitialRefresh();

    expect(mockGetCustomerInfo).toHaveBeenCalledTimes(1);
    expect(value.current.isSubscribed).toBe(true);
    expect(value.current.subscriptionType).toBe("lifetime");
    expect(JSON.parse(mockSecureStore.get(SECURE_KEY) ?? "null")).toMatchObject({
      isSubscribed: true,
      subscriptionType: "lifetime",
    });
    await reconnect();
    expect(mockGetCustomerInfo).toHaveBeenCalledTimes(1);
  });

  it("reports an inactive entitlement as free, overriding a stale subscribed cache", async () => {
    mockSecureStore.set(
      SECURE_KEY,
      JSON.stringify({
        appUserId: "rc_user",
        isSubscribed: true,
        subscriptionType: "quarterly",
        timestamp: Date.now() - 8 * DAY_MS,
      }),
    );
    mockGetCustomerInfo.mockResolvedValue(customerInfo(null));

    const value = await mountProvider();
    expect(value.current.isSubscribed).toBe(true);

    await runInitialRefresh();

    expect(value.current.isSubscribed).toBe(false);
    expect(value.current.subscriptionType).toBe("free");
  });

  it("falls back to an expired cache when RevenueCat fails, and asks again on reconnect", async () => {
    mockSecureStore.set(
      SECURE_KEY,
      JSON.stringify({
        appUserId: "rc_user",
        isSubscribed: true,
        subscriptionType: "quarterly",
        timestamp: Date.now() - 8 * DAY_MS,
      }),
    );
    mockGetCustomerInfo.mockRejectedValue(new Error("rc down"));

    const value = await mountProvider();
    await runInitialRefresh();

    expect(value.current.isSubscribed).toBe(true);
    expect(value.current.isLoading).toBe(false);

    expect(mockGetCustomerInfo).toHaveBeenCalledTimes(1);
    await reconnect();
    expect(mockGetCustomerInfo).toHaveBeenCalledTimes(2);
  });

  it("goes to unknown when RevenueCat fails and there is no cache", async () => {
    mockGetCustomerInfo.mockRejectedValue(new Error("rc down"));

    const value = await mountProvider();
    await runInitialRefresh();

    expect(value.current.isSubscribed).toBeNull();
    expect(value.current.subscriptionType).toBe("unknown");
  });

  it("offline with no cache, is unknown (not loading) and re-checks on reconnect", async () => {
    setConnected(false);

    const value = await mountProvider();
    expect(value.current.isSubscribed).toBeNull();
    expect(value.current.subscriptionType).toBe("unknown");
    expect(value.current.isLoading).toBe(false);
    expect(mockGetCustomerInfo).not.toHaveBeenCalled();

    mockGetCustomerInfo.mockResolvedValue(customerInfo("meetcal_quarterly"));
    await act(async () => {
      setConnected(true);
    });
    await flushEffects();

    expect(mockGetCustomerInfo).toHaveBeenCalledTimes(1);
    expect(value.current.isSubscribed).toBe(true);
  });

  it("does not loop checks when RevenueCat fails while online", async () => {
    const listenersBefore = networkListenerCount();
    mockGetCustomerInfo.mockImplementation(() =>
      mockGetCustomerInfo.mock.calls.length > 5
        ? new Promise(() => {})
        : Promise.reject(new Error("rc down")),
    );

    const value = await mountProvider();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(REFRESH_DELAY_MS * 3);
    });
    await flushEffects();

    expect(mockGetCustomerInfo).toHaveBeenCalledTimes(1);
    expect(networkListenerCount()).toBe(listenersBefore + 1);
    expect(value.current.isSubscribed).toBeNull();
    expect(value.current.isLoading).toBe(false);
  });

  it("recheckSubscription asks RevenueCat again", async () => {
    setConnected(false);
    const value = await mountProvider();
    expect(value.current.isSubscribed).toBeNull();

    await act(async () => {
      setConnected(true);
    });
    await flushEffects();
    mockGetCustomerInfo.mockClear();
    await act(async () => {
      value.current.recheckSubscription();
    });
    await flushEffects();

    expect(mockGetCustomerInfo).toHaveBeenCalledTimes(1);
    expect(value.current.isSubscribed).toBe(false);
  });

  it("re-checks on reconnect only while running on a stale cache", async () => {
    setConnected(false);
    mockSecureStore.set(
      SECURE_KEY,
      JSON.stringify({
        appUserId: "rc_user",
        isSubscribed: true,
        subscriptionType: "quarterly",
        timestamp: Date.now() - 8 * DAY_MS,
      }),
    );

    const value = await mountProvider();
    await runInitialRefresh();
    expect(mockGetCustomerInfo).not.toHaveBeenCalled();

    mockGetCustomerInfo.mockResolvedValue(customerInfo("meetcal_quarterly"));
    await reconnect();

    expect(mockGetCustomerInfo).toHaveBeenCalledTimes(1);
    expect(value.current.isSubscribed).toBe(true);

    await reconnect();
    expect(mockGetCustomerInfo).toHaveBeenCalledTimes(1);
  });

  describe("CustomerInfo listener", () => {
    function listener(): (info: unknown) => Promise<void> {
      const add = Purchases.addCustomerInfoUpdateListener as jest.Mock;
      return add.mock.calls[add.mock.calls.length - 1][0];
    }

    it("publishes an active entitlement and writes it to SecureStore", async () => {
      mockGetCustomerInfo.mockReturnValue(new Promise(() => {}));
      const value = await mountProvider();
      expect(value.current.isSubscribed).toBeNull();
      mockGetCustomerInfo.mockResolvedValue(customerInfo("meetcal_quarterly"));

      await act(async () => {
        await listener()(customerInfo("meetcal_quarterly"));
      });
      await flushEffects();

      expect(value.current.isSubscribed).toBe(true);
      expect(value.current.subscriptionType).toBe("quarterly");
      expect(value.current.isLoading).toBe(false);
      expect(JSON.parse(mockSecureStore.get(SECURE_KEY) ?? "null")).toMatchObject({
        appUserId: "rc_user",
        isSubscribed: true,
        subscriptionType: "quarterly",
      });
    });

    it.each([
      ["keeps a confirmed free plan, and so an open paywall,", null, { isSubscribed: false, isLoading: false }],
      ["stops calling the user free", "meetcal_lifetime", { isSubscribed: null, isLoading: true }],
    ])("%s while it checks an update that names %s", async (_what, plan, during) => {
      mockGetCustomerInfo.mockResolvedValue(customerInfo(null));
      const value = await mountProvider();
      const answer = deferred<ReturnType<typeof customerInfo>>();
      mockGetCustomerInfo.mockReturnValueOnce(answer.promise as never);
      await act(async () => listener()(customerInfo(plan)));
      expect(value.current).toMatchObject(during);
      await act(async () => answer.resolve(customerInfo(plan)));
      await flushEffects();
      expect(value.current).toMatchObject({ isSubscribed: plan !== null, isLoading: false });
    });

    it.each([
      ["keeps a confirmed free plan", "rc_user", false],
      ["forgets another user's free plan", "other", null],
    ])("%s when the check an update started fails", async (_what, currentUser, isSubscribed) => {
      mockGetCustomerInfo.mockResolvedValue(customerInfo(null));
      const value = await mountProvider();
      const identity = jest.mocked(Purchases.getAppUserID);
      identity.mockResolvedValue(currentUser);
      mockGetCustomerInfo.mockRejectedValueOnce(new Error("store unavailable"));
      try {
        await act(async () => listener()(customerInfo(null)));
        await flushEffects();
        expect(value.current).toMatchObject({ isSubscribed, isLoading: false });
      } finally {
        identity.mockResolvedValue("rc_user");
      }
    });

    it("keeps a listener answer unknown when neither the store nor the cache can establish ownership", async () => {
      const stored = JSON.stringify({ appUserId: "rc_user", isSubscribed: true, subscriptionType: "lifetime", timestamp: Date.now() });
      mockSecureStore.set(SECURE_KEY, stored);
      const value = await mountProvider();
      const identity = jest.mocked(Purchases.getAppUserID);
      identity.mockRejectedValue(new Error("unavailable"));
      mockGetCustomerInfo.mockResolvedValue(customerInfo("meetcal_quarterly"));
      try {
        await act(async () => listener()(customerInfo("meetcal_quarterly")));
        await flushEffects();
        expect(value.current.isSubscribed).toBeNull();
        expect(value.current.confirmedEntitlement).toBeNull();
        expect(mockSecureStore.get(SECURE_KEY)).toBe(stored);
      } finally {
        identity.mockResolvedValue("rc_user");
      }
    });

    it("publishes an empty entitlement as free, over a subscribed cache", async () => {
      mockSecureStore.set(
        SECURE_KEY,
        JSON.stringify({ appUserId: "rc_user", isSubscribed: true, subscriptionType: "lifetime", timestamp: Date.now() }),
      );
      const value = await mountProvider();
      expect(value.current.isSubscribed).toBe(true);

      await act(async () => {
        await listener()(customerInfo(null));
      });
      await flushEffects();

      expect(value.current.isSubscribed).toBe(false);
      expect(value.current.subscriptionType).toBe("free");
      expect(JSON.parse(mockSecureStore.get(SECURE_KEY) ?? "null")).toMatchObject({
        isSubscribed: false,
        subscriptionType: "free",
      });
    });
  });

  describe("confirmed entitlement for destructive writes", () => {
    function listener(): (info: unknown) => Promise<void> {
      const add = Purchases.addCustomerInfoUpdateListener as jest.Mock;
      return add.mock.calls[add.mock.calls.length - 1][0];
    }

    it("stamps a check's answer with the RevenueCat user it was about", async () => {
      mockGetCustomerInfo.mockResolvedValue(customerInfo("meetcal_quarterly"));
      const value = await mountProvider();
      expect(value.current.confirmedEntitlement).toEqual({ appUserId: "rc_user", isSubscribed: true });
    });

    it("never stamps a pushed answer on an account; it asks for a check instead", async () => {
      mockGetCustomerInfo.mockReturnValue(new Promise(() => {}));
      const value = await mountProvider();
      const getAppUserID = Purchases.getAppUserID as jest.Mock;
      getAppUserID.mockResolvedValue("free_user");
      mockGetCustomerInfo.mockResolvedValue(customerInfo(null));

      await act(async () => {
        await listener()(customerInfo("meetcal_quarterly"));
      });
      await flushEffects();

      expect(value.current.confirmedEntitlement).toEqual({ appUserId: "free_user", isSubscribed: false });
      expect(value.current.isSubscribed).toBe(false);
      expect(JSON.parse(mockSecureStore.get(SECURE_KEY) ?? "null")).toMatchObject({ appUserId: "free_user", isSubscribed: false });
      getAppUserID.mockResolvedValue("rc_user");
    });
  });

  async function mountLapsedSubscriber(): Promise<{ current: Value }> {
    mockSecureStore.set(
      SECURE_KEY,
      JSON.stringify({ appUserId: "rc_user", isSubscribed: true, subscriptionType: "quarterly", timestamp: Date.now() }),
    );
    const value = await mountProvider();
    await act(async () => jest.mocked(Purchases.addCustomerInfoUpdateListener).mock.lastCall?.[0](customerInfo(null)));
    await flushEffects();
    expect(value.current.isSubscribed).toBe(false);
    return value;
  }

  it("keeps an open paywall in place while the launch refresh runs", async () => {
    const value = await mountLapsedSubscriber();

    const refresh = deferred<ReturnType<typeof customerInfo>>();
    mockGetCustomerInfo.mockReturnValueOnce(refresh.promise);
    await runInitialRefresh();
    expect(value.current).toMatchObject({ isSubscribed: false, isLoading: false });
    await act(async () => refresh.resolve(customerInfo(null)));
  });

  it("does not call a buyer free when the launch refresh replaces the purchase's check and fails", async () => {
    const value = await mountLapsedSubscriber();

    mockGetCustomerInfo.mockReturnValueOnce(new Promise(() => {}));
    await act(async () => value.current.recheckSubscription());
    mockGetCustomerInfo.mockRejectedValueOnce(new Error("store down"));
    await runInitialRefresh();
    expect(value.current).toMatchObject({ isSubscribed: null, isLoading: false });
  });

  describe("racing answers", () => {
    const getAppUserID = Purchases.getAppUserID as jest.Mock;
    function listener(): (info: unknown) => Promise<void> {
      const add = Purchases.addCustomerInfoUpdateListener as jest.Mock;
      return add.mock.calls[add.mock.calls.length - 1][0];
    }
    let appUserId = "$RCAnonymousID:install";
    beforeEach(() => {
      appUserId = "$RCAnonymousID:install";
      getAppUserID.mockImplementation(async () => appUserId);
    });
    afterEach(() => {
      getAppUserID.mockImplementation(async () => "rc_user");
    });

    it("keeps a signed-in purchase when an anonymous check started before logIn answers last", async () => {
      const anonymousCheck = deferred<unknown>();
      mockGetCustomerInfo.mockReturnValueOnce(anonymousCheck.promise as never);
      const value = await mountProvider();
      expect(mockGetCustomerInfo).toHaveBeenCalledTimes(1);

      appUserId = "user_a";
      mockGetCustomerInfo.mockResolvedValue(customerInfo("meetcal_lifetime"));
      await act(async () => {
        await listener()(customerInfo("meetcal_lifetime"));
      });
      await flushEffects();
      expect(value.current.subscriptionType).toBe("lifetime");

      await act(async () => {
        anonymousCheck.resolve(customerInfo(null));
      });
      await flushEffects();

      expect(value.current.isSubscribed).toBe(true);
      expect(value.current.subscriptionType).toBe("lifetime");
      expect(value.current.isLoading).toBe(false);
      expect(JSON.parse(mockSecureStore.get(SECURE_KEY) ?? "null")).toMatchObject({
        appUserId: "user_a",
        isSubscribed: true,
        subscriptionType: "lifetime",
      });
    });

    it("asks again when the RevenueCat user changes mid-check and no listener update arrives", async () => {
      const anonymousCheck = deferred<unknown>();
      mockGetCustomerInfo
        .mockReturnValueOnce(anonymousCheck.promise as never)
        .mockResolvedValueOnce(customerInfo("meetcal_quarterly"));
      const value = await mountProvider();

      appUserId = "user_a";
      await act(async () => {
        anonymousCheck.resolve(customerInfo(null));
      });
      await flushEffects();

      expect(mockGetCustomerInfo).toHaveBeenCalledTimes(2);
      expect(value.current.isSubscribed).toBe(true);
      expect(value.current.subscriptionType).toBe("quarterly");
      expect(JSON.parse(mockSecureStore.get(SECURE_KEY) ?? "null")).toMatchObject({
        appUserId: "user_a",
        isSubscribed: true,
      });
    });

    it("lets a newer check win over an older one that answers later", async () => {
      appUserId = "user_a";
      const olderCheck = deferred<unknown>();
      mockGetCustomerInfo.mockReturnValueOnce(olderCheck.promise as never);
      const value = await mountProvider();

      mockGetCustomerInfo.mockResolvedValueOnce(customerInfo("meetcal_quarterly"));
      await act(async () => {
        value.current.recheckSubscription();
      });
      await flushEffects();
      expect(value.current.subscriptionType).toBe("quarterly");

      await act(async () => {
        olderCheck.resolve(customerInfo(null));
      });
      await flushEffects();

      expect(value.current.isSubscribed).toBe(true);
      expect(value.current.subscriptionType).toBe("quarterly");
      expect(value.current.isLoading).toBe(false);
      expect(value.current.confirmedEntitlement).toEqual({ appUserId: "user_a", isSubscribed: true });
    });

    it("drops a check a listener update superseded, without leaving the provider loading", async () => {
      appUserId = "user_a";
      const check = deferred<unknown>();
      mockGetCustomerInfo.mockReturnValueOnce(check.promise as never);
      const value = await mountProvider();
      expect(value.current.isLoading).toBe(true);

      await act(async () => {
        await listener()(customerInfo(null));
      });
      await flushEffects();
      await act(async () => {
        check.resolve(customerInfo("meetcal_quarterly"));
      });
      await flushEffects();

      expect(value.current.isLoading).toBe(false);
      expect(value.current.subscriptionType).toBe("free");
    });
  });

  it("initializes and runs the delayed refresh once, however often the provider re-renders", async () => {
    mockGetCustomerInfo.mockResolvedValue(customerInfo("meetcal_quarterly"));
    const addListener = Purchases.addCustomerInfoUpdateListener as jest.Mock;

    function Child({ label }: { label: string }) {
      useSubscription();
      return <>{label}</>;
    }
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(
        <SubscriptionProvider>
          <Child label="first" />
        </SubscriptionProvider>,
      );
    });
    await flushEffects();
    for (const label of ["second", "third", "fourth"]) {
      await act(async () => {
        tree.update(
          <SubscriptionProvider>
            <Child label={label} />
          </SubscriptionProvider>,
        );
      });
    }
    await flushEffects();

    await runInitialRefresh();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(REFRESH_DELAY_MS * 3);
    });
    await flushEffects();

    expect(mockGetCustomerInfo).toHaveBeenCalledTimes(1);
    expect(addListener).toHaveBeenCalledTimes(1);
    await act(async () => {
      tree.unmount();
    });
  });

  it("hands consumers the same value when the provider re-renders with nothing changed", async () => {
    mockSecureStore.set(
      SECURE_KEY,
      JSON.stringify({ isSubscribed: true, subscriptionType: "quarterly", timestamp: Date.now(), appUserId: "rc_user" }),
    );
    const seen: Value[] = [];
    function Child() {
      seen.push(useSubscription());
      return null;
    }
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(
        <SubscriptionProvider>
          <Child />
        </SubscriptionProvider>,
      );
    });
    await flushEffects();
    const settled = seen[seen.length - 1];

    await act(async () => {
      tree.update(
        <SubscriptionProvider>
          <Child />
        </SubscriptionProvider>,
      );
    });

    expect(seen[seen.length - 1]).toBe(settled);
    await act(async () => {
      tree.unmount();
    });
  });

  it("does nothing after unmounting while the SecureStore read is pending", async () => {
    const getItem = jest.requireMock("expo-secure-store").getItemAsync as jest.Mock;
    let finishRead!: (raw: string | null) => void;
    getItem.mockImplementationOnce(
      () => new Promise<string | null>((resolve) => {
        finishRead = resolve;
      }),
    );
    const renders: (boolean | null)[] = [];
    function Consumer() {
      renders.push(useSubscription().isSubscribed);
      return null;
    }
    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(
        <SubscriptionProvider>
          <Consumer />
        </SubscriptionProvider>,
      );
    });
    await flushEffects();
    await act(async () => {
      renderer.unmount();
    });
    const rendersAtUnmount = renders.length;

    await act(async () => {
      finishRead(
        JSON.stringify({ appUserId: "rc_user", isSubscribed: true, subscriptionType: "quarterly", timestamp: Date.now() }),
      );
    });
    await runInitialRefresh();

    expect(renders.length).toBe(rendersAtUnmount);
    expect(renders).not.toContain(true);
    expect(mockGetCustomerInfo).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
  });

  it("confirms a successful restore for the account that started it", async () => {
    const value = await mountProvider();
    (Purchases.restorePurchases as jest.Mock).mockResolvedValueOnce(customerInfo("meetcal_lifetime"));
    await act(async () => {
      expect(await value.current.restorePurchases()).toBe(true);
    });
    expect(value.current.isSubscribed).toBe(true);
    expect(value.current.confirmedEntitlement).toEqual({ appUserId: "rc_user", isSubscribed: true });
  });

  it("does not publish a restore that completes after an account switch", async () => {
    const value = await mountProvider();
    const pending = deferred<ReturnType<typeof customerInfo>>();
    (Purchases.restorePurchases as jest.Mock).mockReturnValueOnce(pending.promise);
    let result!: Promise<boolean>;
    await act(async () => {
      result = value.current.restorePurchases();
    });
    expect(value.current.isLoading).toBe(true);
    expect(value.current.isSubscribed).toBeNull();
    (Purchases.getAppUserID as jest.Mock).mockResolvedValueOnce("other");
    await act(async () => {
      pending.resolve(customerInfo("meetcal_lifetime"));
      expect(await result).toBe(false);
    });
    expect(value.current.isSubscribed).toBeNull();
    expect(value.current.isLoading).toBe(false);
    expect(JSON.parse(mockSecureStore.get(SECURE_KEY) ?? "null")).toMatchObject({ isSubscribed: false });
  });

  it("reports a failed restore as not subscribed and keeps the current state", async () => {
    (Purchases.restorePurchases as jest.Mock).mockRejectedValue(new Error("store down"));
    setConnected(false);
    const value = await mountProvider();

    let restored: boolean | undefined;
    await act(async () => {
      restored = await value.current.restorePurchases();
    });

    expect(restored).toBe(false);
    expect(value.current.isSubscribed).toBeNull();
    expect(mockSecureStore.has(SECURE_KEY)).toBe(false);
  });

  it("tags the member in OneSignal with each answer, and again when OneSignal's user changes", async () => {
    mockGetCustomerInfo.mockResolvedValue(customerInfo("meetcal_quarterly"));
    await mountProvider();
    const tags = { is_paid_member: "true", membership_type: "quarterly" };
    expect(jest.mocked(OneSignal.User.addTags).mock.calls).toEqual([[tags]]);

    const onUserChange = jest.mocked(OneSignal.User.addEventListener).mock.calls[0]![1];
    await act(async () => onUserChange({ current: {} } as never));
    await flushEffects();
    expect(jest.mocked(OneSignal.User.addTags).mock.calls).toEqual([[tags], [tags]]);
  });

  describe("storing answers", () => {
    const written = () =>
      jest.mocked(SecureStore.setItemAsync).mock.calls.map(([, stored]) => {
        const { appUserId, subscriptionType } = JSON.parse(stored) as Record<string, unknown>;
        return `${appUserId} ${subscriptionType}`;
      });

    it("writes one at a time, and leaves out an answer a newer one replaced while it waited", async () => {
      const firstWrite = deferred();
      jest.mocked(SecureStore.setItemAsync).mockReturnValueOnce(firstWrite.promise);
      const value = await mountProvider();
      for (const plan of ["meetcal_quarterly", "meetcal_lifetime"]) {
        mockGetCustomerInfo.mockResolvedValue(customerInfo(plan));
        await act(async () => value.current.recheckSubscription());
        await flushEffects();
      }
      expect(value.current.subscriptionType).toBe("lifetime");
      expect(written()).toEqual(["rc_user free"]);

      await act(async () => firstWrite.resolve());
      await flushEffects();
      expect(written()).toEqual(["rc_user free", "rc_user lifetime"]);
    });

    it("writes the user the answer was about, though the store has moved to another", async () => {
      jest.mocked(OneSignal.User.getExternalId).mockImplementationOnce(async () => {
        jest.mocked(Purchases.getAppUserID).mockResolvedValue("someone_else");
        return null;
      });
      await mountProvider();
      jest.mocked(Purchases.getAppUserID).mockImplementation(async () => "rc_user");
      expect(written()).toEqual(["rc_user free"]);
    });
  });

  describe("account changes", () => {
    const ANONYMOUS = "$RCAnonymousID:1";
    const plans = new Map([["user_a", "meetcal_quarterly"], ["user_b", "meetcal_lifetime"]]);
    let store: { user: string; isDown: boolean; cachedFor?: string };

    beforeEach(() => {
      store = { user: "user_a", isDown: false };
      mockAuth = { isLoaded: true, userId: "user_a" };
      const answer = () => {
        if (store.isDown && store.cachedFor !== store.user) throw new Error("store down");
        store.cachedFor = store.user;
        return customerInfo(plans.get(store.user) ?? null);
      };
      jest.mocked(Purchases.getAppUserID).mockImplementation(async () => store.user);
      jest.mocked(Purchases.isAnonymous).mockImplementation(async () => store.user === ANONYMOUS);
      jest.mocked(Purchases.logOut).mockImplementation(async () => {
        store.user = ANONYMOUS;
        return answer();
      });
      jest.mocked(Purchases.logIn).mockImplementation(async (user) => {
        if (store.isDown) throw new Error("store down");
        store.user = user;
        return { customerInfo: answer(), created: false };
      });
      mockGetCustomerInfo.mockImplementation(async () => answer());
    });

    afterEach(() => {
      jest.mocked(Purchases.getAppUserID).mockImplementation(async () => "rc_user");
    });

    async function switchTo(userId: string | null): Promise<void> {
      await act(async () => mockSetAuth({ isLoaded: false, userId: null }));
      await flushEffects();
      await act(async () => mockSetAuth({ isLoaded: true, userId }));
      await flushEffects();
    }

    it("forgets the last user's subscription on sign-out while the store is down", async () => {
      const value = await mountProvider();
      expect(value.current.isSubscribed).toBe(true);

      store.isDown = true;
      await switchTo(null);

      expect(value.current).toMatchObject({ isSubscribed: null, isLoading: false, confirmedEntitlement: null });
    });

    it("forgets the last user's subscription on sign-out offline, before RevenueCat signs out", async () => {
      const value = await mountProvider();
      setConnected(false);
      await switchTo(null);
      expect(store.user).toBe("user_a");
      expect(value.current).toMatchObject({ isSubscribed: null, isLoading: false });

      setConnected(true);
      await reconnect();
      expect(value.current.isSubscribed).toBe(false);
    });

    it("drops the stored subscription when the app starts signed out with RevenueCat still on the last user", async () => {
      store.isDown = true;
      mockAuth = { isLoaded: false, userId: null };
      mockSecureStore.set(
        SECURE_KEY,
        JSON.stringify({ appUserId: "user_a", isSubscribed: true, subscriptionType: "quarterly", timestamp: Date.now() }),
      );
      const value = await mountProvider();
      expect(value.current.isSubscribed).toBe(true);
      await switchTo(null);
      expect(value.current.isSubscribed).toBeNull();
    });

    it("never calls a subscriber who signed in during an outage free, and finds the subscription on the first healthy retry", async () => {
      store.user = ANONYMOUS;
      mockAuth = { isLoaded: true, userId: null };
      const value = await mountProvider();
      expect(value.current.isSubscribed).toBe(false);

      store.isDown = true;
      await switchTo("user_b");
      expect(value.current).toMatchObject({ isSubscribed: null, isLoading: false });

      store.isDown = false;
      await act(async () => value.current.recheckSubscription());
      await flushEffects();
      expect(value.current).toMatchObject({ isSubscribed: true, subscriptionType: "lifetime" });
      expect(value.current.confirmedEntitlement).toEqual({ appUserId: "user_b", isSubscribed: true });
    });

    it("falls back to the signed-in account's stored plan when a restore fails while the store has no user", async () => {
      mockSecureStore.set(
        SECURE_KEY,
        JSON.stringify({ appUserId: "user_a", isSubscribed: true, subscriptionType: "quarterly", timestamp: Date.now() }),
      );
      store = { user: ANONYMOUS, isDown: true };
      jest.mocked(Purchases.restorePurchases).mockRejectedValue(new Error("store down"));
      const value = await mountProvider();
      await act(async () => {
        expect(await value.current.restorePurchases()).toBe(false);
      });
      expect(value.current.isSubscribed).toBe(true);
    });

    it("does not sign the store back in to an account the user left during its check", async () => {
      const value = await mountProvider();
      const slow = deferred<ReturnType<typeof customerInfo>>();
      mockGetCustomerInfo.mockReturnValueOnce(slow.promise);
      await act(async () => value.current.recheckSubscription());
      await switchTo("user_b");
      jest.mocked(Purchases.logIn).mockClear();

      await act(async () => slow.resolve(customerInfo("meetcal_quarterly")));
      await flushEffects();

      expect(Purchases.logIn).not.toHaveBeenCalled();
      expect(value.current.confirmedEntitlement).toEqual({ appUserId: "user_b", isSubscribed: true });
    });

    it("checks the signed-in account when sign-in loads after the store answered for someone else", async () => {
      store.user = ANONYMOUS;
      mockAuth = { isLoaded: false, userId: null };
      const value = await mountProvider();
      expect(value.current.isSubscribed).toBe(false);
      await switchTo("user_b");
      expect(value.current).toMatchObject({ isSubscribed: true, subscriptionType: "lifetime" });
    });
  });
});
