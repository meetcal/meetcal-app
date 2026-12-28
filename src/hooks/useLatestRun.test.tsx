import * as Effect from "effect/Effect";

import { useLatestRun } from "@/hooks/useLatestRun";
import { promised } from "@/test-support/promising";
import { flushEffects } from "@/test-support/async";
import { renderHook } from "@/test-support/render";

describe("useLatestRun", () => {
  it("stops the run before, whose waiter goes on", async () => {
    const hook = renderHook(() => useLatestRun());
    const stopped = jest.fn();
    const waited = promised(hook.current.asLatest(Effect.never.pipe(Effect.onInterrupt(() => Effect.sync(stopped)))));
    await flushEffects();
    expect(stopped).not.toHaveBeenCalled();

    const finished = jest.fn();
    hook.current.run(Effect.sync(finished));
    await expect(waited).resolves.toBeUndefined();
    expect(stopped).toHaveBeenCalledTimes(1);
    expect(finished).toHaveBeenCalledTimes(1);
  });

  it("goes on with the work when only its waiter stops", async () => {
    const hook = renderHook(() => useLatestRun());
    const stopped = jest.fn();
    const waiting = Effect.runFork(hook.current.asLatest(Effect.never.pipe(Effect.onInterrupt(() => Effect.sync(stopped)))));
    waiting.interruptUnsafe();
    await flushEffects();
    expect(stopped).not.toHaveBeenCalled();

    hook.current.stop();
    await flushEffects();
    expect(stopped).toHaveBeenCalledTimes(1);
  });

  it("tells the waiter about a bug in the work", async () => {
    const hook = renderHook(() => useLatestRun());
    const bug = new TypeError("bug");
    await expect(promised(hook.current.asLatest(Effect.die(bug)))).rejects.toBe(bug);
  });
});
