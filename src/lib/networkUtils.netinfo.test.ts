import * as Effect from "effect/Effect";
import { promised } from "@/test-support/promising";
import { deferred, flushPromises, until } from "@/test-support/async";

const reachabilityRequest = jest.spyOn(globalThis, "fetch").mockReturnValue(new Promise(() => {}));

const signal = (connected: boolean) => ({
  type: connected ? "wifi" : "none",
  details: null,
  isConnected: connected,
  isInternetReachable: connected,
});

type Signal = Omit<ReturnType<typeof signal>, "isInternetReachable"> & { isInternetReachable?: boolean };

const unprobedSignal = (connected: boolean): Signal => ({
  type: connected ? "wifi" : "none",
  details: null,
  isConnected: connected,
});

function loadRadio(connected: boolean, pending: Promise<Signal>[] = []) {
  jest.resetModules();
  const native = jest.fn().mockImplementation(async () => signal(connected));
  for (const sample of pending) native.mockReturnValueOnce(sample);
  const ping = jest.fn().mockResolvedValue(1);
  let changed!: (sample: Signal) => void;
  let resume!: (state: string) => void;
  jest.dontMock("@react-native-community/netinfo");
  jest.doMock("react-native", () => ({
    Platform: { OS: "ios" },
    AppState: { addEventListener: (_name: string, listener: typeof resume) => { resume = listener; } },
    NativeModules: { RNCNetInfo: { configure: jest.fn(), getCurrentState: native } },
    NativeEventEmitter: jest.fn(() => ({
      addListener: (_name: string, listener: typeof changed) => {
        changed = listener;
        return { remove: jest.fn() };
      },
    })),
  }));
  jest.doMock("@/lib/api/transport", () => ({
    ...jest.requireActual("@/lib/api/transport"),
    callApi: (call: object) => Effect.tryPromise((signal) => ping({ ...call, signal })),
  }));
  const network: typeof import("@/lib/networkUtils") = require("@/lib/networkUtils");
  const observe = () => promised(network.networkObserved);
  return { network, native, observe, changed, active: () => resume("active"), ping };
}

async function withNativeRadio(connected: boolean) {
  const radio = loadRadio(connected);
  await flushPromises();
  await expect(radio.observe()).resolves.toBe(connected);
  return radio;
}

it.each([true, false])("rechecks conflicting startup samples after a newer %s event during a refresh", async (connected) => {
  const launch = deferred<Signal>();
  const listener = deferred<Signal>();
  const refresh = deferred<Signal>();
  const { native, observe, changed } = loadRadio(connected, [launch.promise, listener.promise, refresh.promise]);
  const initial = observe();
  expect(native).toHaveBeenCalledTimes(3);
  changed(signal(connected));
  await expect(initial).resolves.toBe(connected);
  launch.resolve(signal(!connected));
  await flushPromises();
  listener.resolve(signal(!connected));
  refresh.resolve(signal(!connected));
  await flushPromises();
  await expect(observe()).resolves.toBe(connected);
  expect(native).toHaveBeenCalledTimes(4);
});

it("refreshes once when the implicit startup reads arrive after the first native event without any caller", async () => {
  const delayed = deferred<Signal>();
  const { changed, native, observe } = loadRadio(true, [delayed.promise, delayed.promise]);
  changed(signal(true));
  delayed.resolve(signal(false));
  await flushPromises();
  await expect(observe()).resolves.toBe(true);
  expect(native).toHaveBeenCalledTimes(3);
});

it("rechecks a stale Android startup read taken before the same connection was validated", async () => {
  const launch = deferred<Signal>();
  const { changed, network } = loadRadio(true, [launch.promise, launch.promise]);
  const shown = jest.fn();
  const stop = network.watchNetworkStatus(shown);
  changed(signal(true));
  launch.resolve({ ...signal(true), isInternetReachable: false });
  await flushPromises();
  expect(shown).toHaveBeenLastCalledWith(true);
  await expect(promised(network.networkAvailable)).resolves.toBe(true);
  stop();
});

describe("while iOS has not finished its first reachability request", () => {
  let cancelReachabilityTimers: () => Promise<void>;

  function loadUnprobedRadio(connected: boolean, pending: Promise<Signal>[] = []) {
    const radio = loadRadio(connected, pending);
    radio.native.mockResolvedValue(unprobedSignal(connected));
    cancelReachabilityTimers = () => {
      radio.native.mockResolvedValue(unprobedSignal(false));
      radio.changed(unprobedSignal(false));
      return flushPromises();
    };
    return radio;
  }

  afterEach(() => cancelReachabilityTimers());

  it.each([true, false])("rechecks a stale startup read that contradicts a %s event", async (connected) => {
    const launch = deferred<Signal>();
    const { changed, network } = loadUnprobedRadio(connected, [launch.promise, launch.promise]);
    const shown = jest.fn();
    const stop = network.watchNetworkStatus(shown);
    changed(unprobedSignal(connected));
    launch.resolve(unprobedSignal(!connected));
    await flushPromises();
    expect(shown).toHaveBeenLastCalledWith(connected);
    await expect(promised(network.networkAvailable)).resolves.toBe(connected);
    stop();
  });

  const connectedStartup = () => Array.from({ length: 2 }, () => Promise.resolve(unprobedSignal(true)));

  it("does not ask again when the first request only confirms the connection", async () => {
    const { changed, native, network } = loadUnprobedRadio(true, connectedStartup());
    await flushPromises();
    const startupReads = native.mock.calls.length;
    changed(signal(true));
    await flushPromises();
    await expect(promised(network.networkAvailable)).resolves.toBe(true);
    expect(native).toHaveBeenCalledTimes(startupReads);
  });

  it("stays offline when the first request fails on a connected interface", async () => {
    const failed = deferred<Response>();
    reachabilityRequest.mockReturnValue(failed.promise);
    const { native, network } = loadUnprobedRadio(true, connectedStartup());
    const shown = jest.fn();
    const stop = network.watchNetworkStatus(shown);
    await flushPromises();
    const startupReads = native.mock.calls.length;
    reachabilityRequest.mockReturnValue(new Promise(() => {}));
    failed.reject(new TypeError("Network request failed"));
    await flushPromises();
    expect(shown.mock.calls).toEqual([[true], [false]]);
    await expect(promised(network.networkAvailable)).resolves.toBe(false);
    expect(native).toHaveBeenCalledTimes(startupReads);
    stop();
  });
});

it("takes the final native interface after NetInfo first updates reachability on the old interface", async () => {
  const { network, native, observe, active } = await withNativeRadio(false);
  const retry = jest.fn();
  const shown = jest.fn();
  const stop = network.onReconnect(retry, { jitter: false });
  const hide = network.watchNetworkStatus(shown);
  native.mockResolvedValue(signal(true));
  active();
  await expect(observe()).resolves.toBe(true);
  await flushPromises();
  expect(shown.mock.calls).toEqual([[false], [true]]);
  expect(retry).toHaveBeenCalledTimes(1);
  hide();
  stop();
});

it("discards both reports from a stale offline refresh without interrupting the new connection", async () => {
  const { network, native, observe, changed, active, ping } = await withNativeRadio(true);
  const old = deferred<Signal>();
  native.mockReturnValueOnce(old.promise);
  active();
  const probe = deferred<number>();
  ping.mockReturnValue(probe.promise);
  const shown = jest.fn();
  const stop = network.watchNetworkStatus(shown);
  const checking = observe();
  changed(signal(true));
  await until(() => ping.mock.calls.length === 2);
  old.resolve(signal(false));
  await flushPromises();
  probe.resolve(1);
  await expect(checking).resolves.toBe(true);
  await expect(observe()).resolves.toBe(true);
  expect(shown.mock.calls).toEqual([[true]]);
  stop();
});

it("uses the accepted offline status for new subscribers when NetInfo replays its own stale online result", async () => {
  const { native, network, observe, changed, active } = await withNativeRadio(true);
  const old = deferred<Signal>();
  native.mockReturnValueOnce(old.promise);
  active();
  changed(signal(false));
  await expect(observe()).resolves.toBe(false);
  old.resolve(signal(true));
  await flushPromises();
  await expect(observe()).resolves.toBe(false);
  const retry = jest.fn();
  const stop = network.onReconnect(retry, { jitter: false });
  expect(retry).not.toHaveBeenCalled();
  changed(signal(true));
  expect(retry).toHaveBeenCalledTimes(1);
  stop();
});
