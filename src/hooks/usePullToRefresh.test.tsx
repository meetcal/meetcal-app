import * as Effect from "effect/Effect";
import React from "react";
import { act } from "react-test-renderer";

import { attempting } from "@/lib/effects";
import { usePullToRefresh } from "@/hooks/usePullToRefresh";
import { deferred } from "@/test-support/async";
import { renderHook, renderTree } from "@/test-support/render";

let pull!: ReturnType<typeof usePullToRefresh>;

function Harness({ refresh, meet = null }: { refresh: () => Promise<unknown>; meet?: string | null }) {
  const value = usePullToRefresh(attempting(refresh), meet);
  React.useEffect(() => {
    pull = value;
  });
  return null;
}

it("spins from the pull until its refresh ends, and ignores a second pull meanwhile", async () => {
  const work = deferred<void>();
  const refresh = jest.fn(() => work.promise);
  const tree = renderTree(<Harness refresh={refresh} />);
  expect(pull.refreshing).toBe(false);

  await act(async () => {
    pull.onRefresh();
    pull.onRefresh();
  });
  expect(pull.refreshing).toBe(true);
  expect(refresh).toHaveBeenCalledTimes(1);

  await act(async () => {
    work.resolve();
  });
  expect(pull.refreshing).toBe(false);
  act(() => tree.unmount());
});

it("starts clean on another meet, and the first meet's answer does not stop its spinner", async () => {
  const first = deferred<void>();
  const second = deferred<void>();
  const tree = renderTree(<Harness refresh={() => first.promise} meet="Meet A" />);
  await act(async () => {
    pull.onRefresh();
  });
  act(() => tree.update(<Harness refresh={() => second.promise} meet="Meet B" />));
  expect(pull.refreshing).toBe(false);

  await act(async () => {
    pull.onRefresh();
  });
  expect(pull.refreshing).toBe(true);
  await act(async () => {
    first.resolve();
  });
  expect(pull.refreshing).toBe(true);
  await act(async () => {
    second.resolve();
  });
  expect(pull.refreshing).toBe(false);
  act(() => tree.unmount());
});

it("stops spinning when the refresh fails", async () => {
  const error = jest.spyOn(console, "error").mockImplementation(() => {});
  const failure = new Error("no answer");
  const tree = renderTree(<Harness refresh={() => Promise.reject(failure)} />);
  await act(async () => {
    pull.onRefresh();
  });
  expect(pull.refreshing).toBe(false);
  expect(error).toHaveBeenCalledWith("Pull to refresh failed:", failure);
  error.mockRestore();
  act(() => tree.unmount());
});

it("stops spinning when a bug stops the refresh, and can be pulled again", async () => {
  const error = jest.spyOn(console, "error").mockImplementation(() => {});
  const bug = new TypeError("bug");
  const refresh = jest.fn();
  const refreshed = Effect.sync(refresh).pipe(Effect.andThen(Effect.die(bug)));
  const hook = renderHook(() => usePullToRefresh(refreshed));
  await act(async () => hook.current.onRefresh());
  expect(hook.current.refreshing).toBe(false);
  expect(error).toHaveBeenCalledWith("Pull to refresh failed:", bug);
  await act(async () => hook.current.onRefresh());
  expect(refresh).toHaveBeenCalledTimes(2);
  error.mockRestore();
});
