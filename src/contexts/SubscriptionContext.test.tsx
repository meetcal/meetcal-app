import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import AsyncStorage from "@react-native-async-storage/async-storage";
import Purchases from "react-native-purchases";
import { networkListenerCount, setConnected } from "@/test-support/network";
import {
  SubscriptionProvider,
  useSubscription,
} from "@/contexts/SubscriptionContext";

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

jest.mock("react-native-purchases", () => ({
  __esModule: true,
  default: {
    getCustomerInfo: jest.fn(),
    addCustomerInfoUpdateListener: jest.fn(),
    removeCustomerInfoUpdateListener: jest.fn(),
    getAppUserID: jest.fn(async () => "rc_user"),
    restorePurchases: jest.fn(),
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

async function flush(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  });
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
  await flush();
  return ref;
}

async function runInitialRefresh(): Promise<void> {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(REFRESH_DELAY_MS);
  });
  await flush();
}

describe("SubscriptionProvider", () => {
  beforeEach(async () => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    jest.spyOn(console, "error").mockImplementation(() => {});
    jest.spyOn(console, "warn").mockImplementation(() => {});
    jest.spyOn(console, "log").mockImplementation(() => {});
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
    expect(value.current.isUsingStaleCache).toBe(false);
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

  it("keeps an expired cache offline and marks it stale", async () => {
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
    expect(value.current.isUsingStaleCache).toBe(true);

    await runInitialRefresh();

    expect(mockGetCustomerInfo).not.toHaveBeenCalled();
    expect(value.current.isSubscribed).toBe(true);
    expect(value.current.isUsingStaleCache).toBe(true);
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
    expect(value.current.isUsingStaleCache).toBe(false);
    expect(JSON.parse(mockSecureStore.get(SECURE_KEY) ?? "null")).toMatchObject({
      isSubscribed: true,
      subscriptionType: "lifetime",
    });
    expect(value.current.lastSyncTimestamp).not.toBeNull();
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
    expect(value.current.isUsingStaleCache).toBe(true);

    await runInitialRefresh();

    expect(value.current.isSubscribed).toBe(false);
    expect(value.current.subscriptionType).toBe("free");
    expect(value.current.isUsingStaleCache).toBe(false);
  });

  it("falls back to the cache when RevenueCat fails and keeps the stale flag honest", async () => {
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
    expect(value.current.isUsingStaleCache).toBe(true);
    expect(value.current.isLoading).toBe(false);
  });

  it("goes to unknown when RevenueCat fails and there is no cache", async () => {
    mockGetCustomerInfo.mockRejectedValue(new Error("rc down"));

    const value = await mountProvider();
    await runInitialRefresh();

    expect(value.current.isSubscribed).toBeNull();
    expect(value.current.subscriptionType).toBe("unknown");
    expect(value.current.isUsingStaleCache).toBe(false);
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
    await flush();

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
    await flush();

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
    await flush();
    mockGetCustomerInfo.mockClear();
    await act(async () => {
      value.current.recheckSubscription();
    });
    await flush();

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
    expect(value.current.isUsingStaleCache).toBe(true);
    expect(mockGetCustomerInfo).not.toHaveBeenCalled();

    mockGetCustomerInfo.mockResolvedValue(customerInfo("meetcal_quarterly"));
    await act(async () => {
      setConnected(true);
    });
    await flush();

    expect(mockGetCustomerInfo).toHaveBeenCalledTimes(1);
    expect(value.current.isUsingStaleCache).toBe(false);
    expect(value.current.isSubscribed).toBe(true);

    await act(async () => {
      setConnected(true);
    });
    await flush();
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

      await act(async () => {
        await listener()(customerInfo("meetcal_quarterly"));
      });
      await flush();

      expect(value.current.isSubscribed).toBe(true);
      expect(value.current.subscriptionType).toBe("quarterly");
      expect(value.current.isLoading).toBe(false);
      expect(JSON.parse(mockSecureStore.get(SECURE_KEY) ?? "null")).toMatchObject({
        appUserId: "rc_user",
        isSubscribed: true,
        subscriptionType: "quarterly",
      });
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
      await flush();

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
      await flush();

      expect(value.current.confirmedEntitlement).toEqual({ appUserId: "free_user", isSubscribed: false });
      getAppUserID.mockResolvedValue("rc_user");
    });
  });

  describe("racing answers", () => {
    const getAppUserID = Purchases.getAppUserID as jest.Mock;
    function listener(): (info: unknown) => Promise<void> {
      const add = Purchases.addCustomerInfoUpdateListener as jest.Mock;
      return add.mock.calls[add.mock.calls.length - 1][0];
    }
    function deferred<T>() {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((done) => {
        resolve = done;
      });
      return { promise, resolve };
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
      await act(async () => {
        await listener()(customerInfo("meetcal_lifetime"));
      });
      await flush();
      expect(value.current.subscriptionType).toBe("lifetime");

      await act(async () => {
        anonymousCheck.resolve(customerInfo(null));
      });
      await flush();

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
      await flush();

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
      await flush();
      expect(value.current.subscriptionType).toBe("quarterly");

      await act(async () => {
        olderCheck.resolve(customerInfo(null));
      });
      await flush();

      expect(value.current.isSubscribed).toBe(true);
      expect(value.current.subscriptionType).toBe("quarterly");
      expect(value.current.isLoading).toBe(false);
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
      await flush();
      await act(async () => {
        check.resolve(customerInfo("meetcal_quarterly"));
      });
      await flush();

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
    await flush();
    for (const label of ["second", "third", "fourth"]) {
      await act(async () => {
        tree.update(
          <SubscriptionProvider>
            <Child label={label} />
          </SubscriptionProvider>,
        );
      });
    }
    await flush();

    await runInitialRefresh();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(REFRESH_DELAY_MS * 3);
    });
    await flush();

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
    await flush();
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
    await flush();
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
});
