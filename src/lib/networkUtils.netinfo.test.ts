import { promised } from "@/lib/effects";
import { deferred, flushPromises, until } from "@/test-support/async";

const signal = (connected: boolean) => ({
  type: connected ? "wifi" : "none",
  details: null,
  isConnected: connected,
  isInternetReachable: connected,
});

type Signal = ReturnType<typeof signal>;

async function withNativeRadio(connected: boolean) {
  jest.resetModules();
  const native = jest.fn().mockImplementation(async () => signal(connected));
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
  jest.doMock("@/lib/api/transport", () => ({ ...jest.requireActual("@/lib/api/transport"), callApi: ping }));
  const network: typeof import("@/lib/networkUtils") = require("@/lib/networkUtils");
  await flushPromises();
  const observe = () => promised(network.networkObserved);
  await expect(observe()).resolves.toBe(connected);
  return { network, native, observe, changed, active: () => resume("active"), ping };
}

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
