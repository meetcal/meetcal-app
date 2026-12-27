import React from "react";
import { AccessibilityInfo } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import { REDUCE_MOTION, SCREEN_READER, useAccessibilitySetting } from "@/hooks/useAccessibilitySetting";
import { deferred, flushEffects } from "@/test-support/async";
import { itemAt } from "@/test-support/checked-access";

describe.each([
  ["reduced motion", REDUCE_MOTION, "isReduceMotionEnabled" as const, true],
  ["the screen reader", SCREEN_READER, "isScreenReaderEnabled" as const, false],
])("following %s", (_name, setting, read, whenUnreadable) => {
  const listen = jest.mocked(AccessibilityInfo.addEventListener);
  let shown: boolean;
  let tree: ReactTestRenderer;

  async function follow(untilRead: boolean) {
    function Harness() {
      shown = useAccessibilitySetting(setting, untilRead);
      return null;
    }
    listen.mockClear();
    act(() => {
      tree = create(<Harness />);
    });
    await flushEffects();
  }
  const change = (enabled: boolean) => {
    const [event, listener] = itemAt(listen.mock.calls, -1);
    expect(event).toBe(setting.changed);
    act(() => (listener as (next: boolean) => void)(enabled));
  };

  afterEach(() => act(() => tree.unmount()));

  it("shows what the device answers, then each change", async () => {
    jest.mocked(AccessibilityInfo[read]).mockResolvedValueOnce(true);
    await follow(false);
    expect(shown).toBe(true);
    change(false);
    expect(shown).toBe(false);
  });

  it("keeps a change that arrives before the first answer", async () => {
    const first = deferred<boolean>();
    jest.mocked(AccessibilityInfo[read]).mockReturnValueOnce(first.promise);
    await follow(false);
    change(true);
    first.resolve(false);
    await flushEffects();
    expect(shown).toBe(true);
  });

  it("falls back when the device cannot answer", async () => {
    jest.mocked(AccessibilityInfo[read]).mockRejectedValueOnce(new Error("unavailable"));
    await follow(!whenUnreadable);
    expect(shown).toBe(whenUnreadable);
  });
});
