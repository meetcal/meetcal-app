import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { promised } from "@/test-support/promising";
import { deferred, flushPromises, until } from "@/test-support/async";
import { itemAt } from "@/test-support/checked-access";

type NetInfoMock = {
  configure: jest.Mock;
  addEventListener: jest.Mock;
  fetch: jest.Mock;
  refresh: jest.Mock;
  __listeners: Set<(state: State) => void>;
};

let NetInfo: NetInfoMock;
let isOfflineModeSimulated: jest.Mock;
let networkUtils: typeof import("@/lib/networkUtils");
let appChanged: (state: string) => void;
let ping: jest.Mock;

function loadModule() {
  jest.resetModules();
  isOfflineModeSimulated = jest.fn(() => false);
  ping = jest.fn().mockResolvedValue(1);
  jest.doMock("@/lib/api/transport", () => ({
    ...jest.requireActual("@/lib/api/transport"),
    callApi: (call: object) => Effect.tryPromise((signal) => ping({ ...call, signal })),
  }));
  jest.doMock("@/config/development", () => ({
    __esModule: true,
    isOfflineModeSimulated,
  }));
  jest.doMock("react-native", () => ({
    AppState: { addEventListener: (_event: string, listener: typeof appChanged) => { appChanged = listener; } },
  }));
  NetInfo = require("@react-native-community/netinfo");
  networkUtils = require("@/lib/networkUtils");
}

beforeEach(() => {
  jest.spyOn(console, "log").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
  loadModule();
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("the network subscription", () => {
  it("refreshes a stale online sample natively even when NetInfo still has it cached", async () => {
    const now = jest.spyOn(Date, "now").mockReturnValue(0);
    report(ONLINE);
    NetInfo.fetch.mockResolvedValue(ONLINE);
    NetInfo.refresh.mockResolvedValue(OFFLINE);
    now.mockReturnValue(3000);
    await expect(confirmNetwork()).resolves.toBe(false);
    expect(NetInfo.refresh).toHaveBeenCalledTimes(1);
    expect(NetInfo.fetch).not.toHaveBeenCalled();
  });

  it("invalidates even a recent confirmation on return from the background", async () => {
    report(ONLINE);
    await expect(confirmNetwork()).resolves.toBe(true);
    NetInfo.refresh.mockResolvedValue(OFFLINE);
    appChanged("background");
    expect(NetInfo.refresh).not.toHaveBeenCalled();
    appChanged("active");
    await expect(confirmNetwork()).resolves.toBe(false);
    expect(NetInfo.refresh).toHaveBeenCalledTimes(1);
  });

  it("does not restore a pre-background confirmation when a fresh check fails", async () => {
    const old = deferred<State>();
    NetInfo.refresh.mockReturnValueOnce(old.promise).mockRejectedValueOnce(new Error("no radio"));
    const previous = confirmNetwork();
    appChanged("active");
    const current = confirmNetwork();
    old.resolve(ONLINE);
    await expect(Promise.all([previous, current])).resolves.toEqual([false, false]);
    expect(NetInfo.refresh).toHaveBeenCalledTimes(2);
  });

  it("starts after NetInfo is configured, which drops every earlier subscription", () => {
    expect(NetInfo.configure).toHaveBeenCalledTimes(1);
    expect(itemAt(NetInfo.configure.mock.invocationCallOrder, 0)).toBeLessThan(
      itemAt(NetInfo.addEventListener.mock.invocationCallOrder, 0),
    );
  });

  it("replaces a remembered offline answer the moment the connection returns", async () => {
    NetInfo.refresh.mockResolvedValue({ isConnected: false, isInternetReachable: false });
    await expect(readNetwork()).resolves.toBe(false);
    for (const listener of NetInfo.__listeners) listener({ isConnected: true, isInternetReachable: true });
    await expect(readNetwork()).resolves.toBe(true);
  });

  it.each([true, false])("keeps a newer %s event for the current and next check when a pending read disagrees", async (connected) => {
    const answer = deferred<State>();
    NetInfo.refresh.mockReturnValueOnce(answer.promise);
    const checking = readNetwork();
    report(connected ? ONLINE : OFFLINE);
    answer.resolve(connected ? OFFLINE : ONLINE);
    await expect(checking).resolves.toBe(connected);
    await expect(readNetwork()).resolves.toBe(connected);
    expect(NetInfo.refresh).toHaveBeenCalledTimes(1);
  });
});

const readNetwork = () => promised(networkUtils.networkAvailable);
const confirmNetwork = () => promised(networkUtils.networkConfirmed);
const observeNetwork = () => promised(networkUtils.networkObserved);

describe("confirmation before account changes and cache clears", () => {
  it("keeps ordinary requests independent and shares a short-lived unauthenticated ping for decisions", async () => {
    const now = jest.spyOn(Date, "now").mockReturnValue(0);
    report(ONLINE);
    await expect(readNetwork()).resolves.toBe(true);
    expect(ping).not.toHaveBeenCalled();
    await expect(Promise.all([observeNetwork(), confirmNetwork()])).resolves.toEqual([true, true]);
    now.mockReturnValue(2999);
    await expect(confirmNetwork()).resolves.toBe(true);
    expect(ping).toHaveBeenCalledTimes(1);
    expect(ping).toHaveBeenCalledWith({ kind: "query", path: "/ping", fn: "system:ping", args: {}, signal: expect.anything() });
    now.mockReturnValue(3000);
    NetInfo.refresh.mockResolvedValue(ONLINE);
    ping.mockResolvedValueOnce(0);
    await expect(observeNetwork()).resolves.toBeNull();
    expect(ping).toHaveBeenCalledTimes(2);
    await expect(confirmNetwork()).resolves.toBe(true);
    expect(ping).toHaveBeenCalledTimes(3);
  });

  it("does not trust a pre-background answer re-emitted by a queued native refresh", async () => {
    const old = echoedRefresh();
    NetInfo.refresh.mockReturnValue(old.promise);
    const previous = confirmNetwork();
    report(OFFLINE);
    await expect(previous).resolves.toBe(false);
    appChanged("active");
    ping.mockRejectedValueOnce(new Error("server unavailable"));
    const current = observeNetwork();
    old.resolve(ONLINE);
    await expect(current).resolves.toBeNull();
    expect(ping).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["disconnect", false],
    ["uncertain report", null],
    ["stale echo", true],
  ] as const)("settles a pending %s before accepting a simultaneous successful ping", async (event, expected) => {
    const stale = echoedRefresh();
    NetInfo.refresh.mockReturnValue(stale.promise);
    const initial = readNetwork();
    report(ONLINE);
    await expect(initial).resolves.toBe(true);
    const response = deferred<number>();
    ping.mockReturnValue(response.promise);
    const checking = observeNetwork();
    await until(() => ping.mock.calls.length === 1);
    if (event === "stale echo") stale.resolve(OFFLINE);
    else report(event === "disconnect" ? OFFLINE : { isInternetReachable: null });
    response.resolve(1);
    await expect(checking).resolves.toBe(expected);
    await expect(observeNetwork()).resolves.toBe(expected);
    expect(ping).toHaveBeenCalledTimes(1);
    if (event !== "stale echo") stale.resolve(ONLINE);
    await flushPromises();
  });

  it("ignores a superseded native refresh echo while confirming a newer connection", async () => {
    const stale = echoedRefresh();
    NetInfo.refresh.mockReturnValue(stale.promise);
    const initial = observeNetwork();
    report(OFFLINE);
    await expect(initial).resolves.toBe(false);
    const connected = deferred<number>();
    ping.mockReturnValue(connected.promise);
    appChanged("active");
    const checking = observeNetwork();
    report(ONLINE);
    await until(() => ping.mock.calls.length === 1);
    const shown = jest.fn();
    const stop = networkUtils.watchNetworkStatus(shown);
    stale.resolve(OFFLINE);
    await flushPromises();
    connected.resolve(1);
    await expect(checking).resolves.toBe(true);
    await expect(readNetwork()).resolves.toBe(true);
    expect(shown.mock.calls).toEqual([[true]]);
    stop();
  });

  it("requires a fresh sample when a foreground refresh coalesced with a pre-background offline answer", async () => {
    const stale = echoedRefresh();
    NetInfo.refresh.mockReturnValueOnce(stale.promise).mockReturnValueOnce(stale.promise).mockResolvedValueOnce(ONLINE);
    const first = observeNetwork();
    appChanged("active");
    const next = observeNetwork();
    stale.resolve(OFFLINE);
    await expect(first).resolves.toBeNull();
    await expect(next).resolves.toBe(true);
    expect(NetInfo.refresh).toHaveBeenCalledTimes(3);
  });

  it("checks a second event against a stalled refresh before an immediate read and bounds native waiters", async () => {
    const stalled = echoedRefresh();
    NetInfo.refresh.mockReturnValue(stalled.promise);
    const initial = observeNetwork();
    report(OFFLINE);
    await expect(initial).resolves.toBe(false);
    report(ONLINE);
    await expect(observeNetwork()).resolves.toBe(true);
    for (let index = 0; index < 4; index += 1) appChanged("active");
    expect(NetInfo.refresh).toHaveBeenCalledTimes(2);
    NetInfo.refresh.mockResolvedValue(ONLINE);
    const current = observeNetwork();
    stalled.resolve(OFFLINE);
    await expect(current).resolves.toBe(true);
    expect(NetInfo.refresh).toHaveBeenCalledTimes(3);
  });

  it("requires the server to answer again when a foreground refresh carries an old positive", async () => {
    report(ONLINE);
    await expect(confirmNetwork()).resolves.toBe(true);
    NetInfo.refresh.mockResolvedValue(ONLINE);
    ping.mockRejectedValueOnce(new Error("no internet"));
    appChanged("active");
    await expect(confirmNetwork()).resolves.toBe(false);
    expect(ping).toHaveBeenCalledTimes(2);
  });

  it("aborts a pending ping on disconnect and discards a late success", async () => {
    const stale = deferred<number>();
    ping.mockReturnValueOnce(stale.promise);
    report(ONLINE);
    const checking = observeNetwork();
    report(OFFLINE);
    await expect(checking).resolves.toBe(false);
    expect(ping).toHaveBeenCalledWith(expect.objectContaining({ signal: expect.objectContaining({ aborted: true }) }));
    stale.resolve(1);
    report(ONLINE);
    await expect(confirmNetwork()).resolves.toBe(true);
    expect(ping).toHaveBeenCalledTimes(2);
  });

  it("leaves a silent server unconfirmed and aborts the probe after three seconds", async () => {
    jest.useFakeTimers();
    try {
      report(ONLINE);
      ping.mockReturnValueOnce(deferred<number>().promise);
      const pending = observeNetwork();
      await jest.advanceTimersByTimeAsync(3000);
      await expect(pending).resolves.toBeNull();
      expect(ping).toHaveBeenCalledWith(expect.objectContaining({ signal: expect.objectContaining({ aborted: true }) }));
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("networkAvailable", () => {
  it("short-circuits to false when offline mode is simulated", async () => {
    isOfflineModeSimulated.mockReturnValue(true);
    await expect(readNetwork()).resolves.toBe(false);
    await expect(confirmNetwork()).resolves.toBe(false);
    expect(NetInfo.refresh).not.toHaveBeenCalled();
  });

  it("returns true when the network is reachable", async () => {
    NetInfo.refresh.mockResolvedValue({ isInternetReachable: true });
    await expect(readNetwork()).resolves.toBe(true);
  });

  it("returns false only when reachability is explicitly false", async () => {
    NetInfo.refresh.mockResolvedValue({ isInternetReachable: false });
    await expect(readNetwork()).resolves.toBe(false);
  });

  it("treats unknown (null) reachability as available", async () => {
    NetInfo.refresh.mockResolvedValue({
      isConnected: true,
      isInternetReachable: null,
    });
    await expect(readNetwork()).resolves.toBe(true);
    await expect(confirmNetwork()).resolves.toBe(false);
    report(ONLINE);
    await expect(confirmNetwork()).resolves.toBe(true);
    report({ isConnected: false, isInternetReachable: true });
    await expect(confirmNetwork()).resolves.toBe(false);
    expect(NetInfo.refresh).toHaveBeenCalledTimes(1);
  });

  it("does not treat a previously reachable network as confirmed after a failed read", async () => {
    const now = jest.spyOn(Date, "now").mockReturnValue(0);
    report(ONLINE);
    now.mockReturnValue(3000);
    NetInfo.refresh.mockRejectedValueOnce(new Error("radio")).mockResolvedValueOnce(ONLINE);
    await expect(Promise.all([readNetwork(), confirmNetwork()])).resolves.toEqual([true, false]);
    expect(NetInfo.refresh).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledTimes(1);
    await expect(confirmNetwork()).resolves.toBe(true);
    expect(NetInfo.refresh).toHaveBeenCalledTimes(2);
  });

  it("returns false when the interface is down even if reachability is unknown", async () => {
    NetInfo.refresh.mockResolvedValue({
      isConnected: false,
      isInternetReachable: null,
    });
    await expect(readNetwork()).resolves.toBe(false);
  });

  it("leaves a shared check running after a caller stops waiting", async () => {
    const answer = deferred<State>();
    NetInfo.refresh.mockReturnValueOnce(answer.promise);
    const check = networkUtils.networkAvailable;
    expect(NetInfo.refresh).not.toHaveBeenCalled();
    const first = Effect.runFork(check);
    const other = readNetwork();
    await promised(Fiber.interrupt(first));
    answer.resolve(OFFLINE);
    await expect(other).resolves.toBe(false);
    await expect(readNetwork()).resolves.toBe(false);
    expect(NetInfo.refresh).toHaveBeenCalledTimes(1);
  });

  it("checks again after the clock moves backwards", async () => {
    const now = jest.spyOn(Date, "now").mockReturnValue(5000);
    NetInfo.refresh.mockResolvedValueOnce(OFFLINE).mockResolvedValueOnce(ONLINE);
    await expect(readNetwork()).resolves.toBe(false);
    now.mockReturnValue(1000);
    await expect(readNetwork()).resolves.toBe(true);
  });

  it("releases everyone waiting on a stalled read when an event arrives and checks again after expiry", async () => {
    const now = jest.spyOn(Date, "now").mockReturnValue(0);
    const stale = deferred<State>();
    NetInfo.refresh.mockReturnValueOnce(stale.promise).mockResolvedValueOnce(ONLINE);
    const original = Promise.all([readNetwork(), readNetwork()]);
    report(OFFLINE);
    await expect(original).resolves.toEqual([false, false]);
    expect(console.error).not.toHaveBeenCalled();
    now.mockReturnValue(3000);
    const fresh = readNetwork();
    try {
      expect(NetInfo.refresh).toHaveBeenCalledTimes(2);
      await expect(fresh).resolves.toBe(true);
    } finally {
      stale.resolve(OFFLINE);
    }
    await expect(readNetwork()).resolves.toBe(true);
  });

  it.each([true, false])("bounds a stalled read and shares the %s fallback without caching it", async (fallback) => {
    jest.useFakeTimers();
    const stale = deferred<State>();
    try {
      if (!fallback) report(OFFLINE);
      await jest.advanceTimersByTimeAsync(3000);
      NetInfo.refresh.mockReturnValueOnce(stale.promise).mockResolvedValueOnce(fallback ? OFFLINE : ONLINE);
      const checking = Promise.all([readNetwork(), readNetwork(), confirmNetwork()]);
      await jest.advanceTimersByTimeAsync(2999);
      expect(console.error).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
      await expect(checking).resolves.toEqual([fallback, fallback, false]);
      expect(console.error).toHaveBeenCalledTimes(1);
      expect(console.error).toHaveBeenCalledWith("Error checking network availability:", expect.objectContaining({ _tag: "TimeoutError" }));
      await expect(readNetwork()).resolves.toBe(!fallback);
      stale.resolve(fallback ? ONLINE : OFFLINE);
      await jest.advanceTimersByTimeAsync(1);
      await expect(readNetwork()).resolves.toBe(!fallback);
      expect(NetInfo.refresh).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it("caches the result within the cache window", async () => {
    NetInfo.refresh.mockResolvedValue({ isInternetReachable: true });
    await readNetwork();
    await readNetwork();
    expect(NetInfo.refresh).toHaveBeenCalledTimes(1);
  });

  it("re-fetches once the cache window has elapsed", async () => {
    NetInfo.refresh.mockResolvedValue({ isInternetReachable: true });
    const nowSpy = jest.spyOn(Date, "now");
    nowSpy.mockReturnValue(0);
    await readNetwork();
    nowSpy.mockReturnValue(5000);
    await readNetwork();
    expect(NetInfo.refresh).toHaveBeenCalledTimes(2);
  });

  it("de-dupes concurrent checks into a single fetch", async () => {
    let resolveFetch: (state: { isInternetReachable: boolean }) => void;
    NetInfo.refresh.mockReturnValue(
      new Promise((resolve) => {
        resolveFetch = resolve;
      }),
    );

    const first = readNetwork();
    const second = readNetwork();
    resolveFetch!({ isInternetReachable: true });

    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
    expect(NetInfo.refresh).toHaveBeenCalledTimes(1);
  });

  it("assumes available when the check throws and there is no prior state", async () => {
    NetInfo.refresh.mockRejectedValue(new Error("boom"));
    await expect(readNetwork()).resolves.toBe(true);
  });

  it("shares one failed read, reports it once and tries again on the next check", async () => {
    const failure = new Error("radio");
    NetInfo.refresh.mockRejectedValueOnce(failure).mockResolvedValueOnce(OFFLINE);
    await expect(Promise.all([readNetwork(), readNetwork()])).resolves.toEqual([true, true]);
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledWith("Error checking network availability:", failure);
    await expect(readNetwork()).resolves.toBe(false);
    expect(NetInfo.refresh).toHaveBeenCalledTimes(2);
  });

  it("falls back to the last known state when a later check throws", async () => {
    const nowSpy = jest.spyOn(Date, "now");
    nowSpy.mockReturnValue(0);
    NetInfo.refresh.mockResolvedValue({ isInternetReachable: false });
    await expect(readNetwork()).resolves.toBe(false);

    nowSpy.mockReturnValue(5000);
    NetInfo.refresh.mockRejectedValue(new Error("boom"));
    await expect(readNetwork()).resolves.toBe(false);
  });
});

type State = { isConnected?: boolean; isInternetReachable: boolean | null };

const ONLINE: State = { isInternetReachable: true };
const OFFLINE: State = { isInternetReachable: false };

function report(...states: State[]) {
  for (const state of states) for (const listener of [...NetInfo.__listeners]) listener(state);
}

function echoedRefresh() {
  const pending = deferred<State>();
  const promise = pending.promise.then((state) => {
    report(state);
    return state;
  });
  return { promise, resolve: pending.resolve };
}

const settleFirstCheck = () => readNetwork();

describe("watchNetworkStatus", () => {
  it("reports the first check, then each change once", async () => {
    NetInfo.refresh.mockResolvedValue(ONLINE);
    const listener = jest.fn();
    networkUtils.watchNetworkStatus(listener);
    expect(listener).not.toHaveBeenCalled();
    await settleFirstCheck();
    expect(listener.mock.calls).toEqual([[true]]);

    report(ONLINE, OFFLINE, OFFLINE, { isInternetReachable: null }, { isConnected: false, isInternetReachable: null });
    expect(listener.mock.calls).toEqual([[true], [false], [true], [false]]);
  });

  it.each([true, false])("drops a first check of %s that arrives after an event", async (firstCheck) => {
    let finishCheck!: (state: State) => void;
    NetInfo.refresh.mockReturnValue(new Promise((resolve) => { finishCheck = resolve; }));
    const listener = jest.fn();
    networkUtils.watchNetworkStatus(listener);
    report(firstCheck ? OFFLINE : ONLINE);
    finishCheck(firstCheck ? ONLINE : OFFLINE);
    await settleFirstCheck();
    expect(listener.mock.calls).toEqual([[!firstCheck]]);
  });

  it("reports nothing once stopped, the first check included", async () => {
    NetInfo.refresh.mockResolvedValue(ONLINE);
    const listener = jest.fn();
    const listenersBefore = NetInfo.__listeners.size;
    const stop = networkUtils.watchNetworkStatus(listener);
    const queued = [...NetInfo.__listeners];
    stop();
    expect(NetInfo.__listeners.size).toBe(listenersBefore);
    await settleFirstCheck();
    for (const notify of queued) notify(ONLINE);
    report(OFFLINE);
    expect(listener).not.toHaveBeenCalled();
  });

  it("reports offline, and listens to nothing, while offline mode is simulated", async () => {
    isOfflineModeSimulated.mockReturnValue(true);
    const listenersBefore = NetInfo.__listeners.size;
    const listener = jest.fn();
    networkUtils.watchNetworkStatus(listener);
    await settleFirstCheck();
    expect(listener.mock.calls).toEqual([[false]]);
    expect(NetInfo.__listeners.size).toBe(listenersBefore);
  });
});

it("reports the first confirmed connection without requiring an earlier disconnect", () => {
  const listener = jest.fn();
  const stop = networkUtils.onNetworkResolved(listener);
  report({ isConnected: true, isInternetReachable: null });
  expect(listener).not.toHaveBeenCalled();
  report(ONLINE);
  expect(listener).toHaveBeenCalledTimes(1);
  stop();
  report(ONLINE);
  expect(listener).toHaveBeenCalledTimes(1);
});

it("notifies an undecided account when the device reports offline", () => {
  const listener = jest.fn();
  const stop = networkUtils.onNetworkResolved(listener, null);
  report({ isConnected: true, isInternetReachable: null }, OFFLINE);
  expect(listener).toHaveBeenCalledTimes(1);
  stop();
});

describe("onReconnect", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const passJitter = () => jest.advanceTimersByTime(networkUtils.RECONNECT_REFETCH_JITTER_MAX_MS);

  it("fires once for a flapping connection, after the jitter", () => {
    const listener = jest.fn();
    networkUtils.onReconnect(listener);
    report(OFFLINE, ONLINE, OFFLINE, ONLINE);
    expect(listener).not.toHaveBeenCalled();
    passJitter();
    expect(listener).toHaveBeenCalledTimes(1);
    report(OFFLINE, ONLINE);
    passJitter();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("ignores an online report that no offline report came before", () => {
    const listener = jest.fn();
    networkUtils.onReconnect(listener);
    report(ONLINE, ONLINE);
    passJitter();
    expect(listener).not.toHaveBeenCalled();
  });

  it("waits through an uncertain interface report for the actual reconnect", () => {
    const listener = jest.fn();
    const stop = networkUtils.onReconnect(listener, { jitter: false });
    report(OFFLINE, { isConnected: true, isInternetReachable: null });
    expect(listener).not.toHaveBeenCalled();
    report(ONLINE, ONLINE);
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
  });

  it("fires at once without the jitter", () => {
    const listener = jest.fn();
    networkUtils.onReconnect(listener, { jitter: false });
    report(OFFLINE, ONLINE);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("drops a waiting call when it is stopped", () => {
    const listener = jest.fn();
    const stop = networkUtils.onReconnect(listener);
    report(OFFLINE, ONLINE);
    stop();
    passJitter();
    expect(listener).not.toHaveBeenCalled();
  });

  it("ignores events queued by the native listener before it was removed", () => {
    const listener = jest.fn();
    const stop = networkUtils.onReconnect(listener, { jitter: false });
    report(OFFLINE);
    const queued = [...NetInfo.__listeners];
    stop();
    for (const notify of queued) notify(ONLINE);
    expect(listener).not.toHaveBeenCalled();
  });
});

describe("reconnectRefetchDelayMs", () => {
  it("spreads reconnect refetches over a bounded window", () => {
    expect(networkUtils.reconnectRefetchDelayMs(() => 0)).toBe(0);
    expect(networkUtils.reconnectRefetchDelayMs(() => 0.5)).toBe(
      Math.floor(networkUtils.RECONNECT_REFETCH_JITTER_MAX_MS / 2),
    );
    expect(networkUtils.reconnectRefetchDelayMs(() => 1)).toBe(networkUtils.RECONNECT_REFETCH_JITTER_MAX_MS - 1);
    for (let i = 0; i < 50; i += 1) {
      const delay = networkUtils.reconnectRefetchDelayMs();
      expect(delay).toBeGreaterThanOrEqual(0);
      expect(delay).toBeLessThan(networkUtils.RECONNECT_REFETCH_JITTER_MAX_MS);
    }
  });
});
