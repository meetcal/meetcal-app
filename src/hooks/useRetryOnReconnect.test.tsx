import React from "react";
import { act, create } from "react-test-renderer";

import { RECONNECT_REFETCH_JITTER_MAX_MS } from "@/lib/networkUtils";
import { useRetryOnReconnect } from "@/hooks/useRetryOnReconnect";
import { networkListenerCount, setConnected } from "@/test-support/network";

function Harness({ active, retry }: { active: boolean; retry: () => void }) {
  useRetryOnReconnect(active, retry);
  return null;
}

const notify = (isConnected: boolean) => {
  act(() => {
    setConnected(isConnected);
  });
};
const passJitter = () => {
  act(() => {
    jest.advanceTimersByTime(RECONNECT_REFETCH_JITTER_MAX_MS);
  });
};

describe("useRetryOnReconnect", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("retries once on an offline -> online edge, after the jitter", () => {
    const listenersBefore = networkListenerCount();
    const retry = jest.fn();
    let tree!: ReturnType<typeof create>;
    act(() => {
      tree = create(<Harness active retry={retry} />);
    });

    notify(false);
    notify(true);
    notify(false);
    notify(true);
    expect(retry).not.toHaveBeenCalled();
    passJitter();
    expect(retry).toHaveBeenCalledTimes(1);

    act(() => tree.unmount());
    expect(networkListenerCount()).toBe(listenersBefore);
  });

  it("does nothing for an online report that was never preceded by offline", () => {
    const retry = jest.fn();
    let tree!: ReturnType<typeof create>;
    act(() => {
      tree = create(<Harness active retry={retry} />);
    });

    notify(true);
    passJitter();
    expect(retry).not.toHaveBeenCalled();
    act(() => tree.unmount());
  });

  it("does not listen while inactive, and drops a pending retry when it stops", () => {
    const listenersBefore = networkListenerCount();
    const retry = jest.fn();
    let tree!: ReturnType<typeof create>;
    act(() => {
      tree = create(<Harness active={false} retry={retry} />);
    });
    expect(networkListenerCount()).toBe(listenersBefore);

    act(() => tree.update(<Harness active retry={retry} />));
    notify(false);
    notify(true);
    act(() => tree.update(<Harness active={false} retry={retry} />));
    passJitter();
    expect(retry).not.toHaveBeenCalled();
    act(() => tree.unmount());
  });
});
