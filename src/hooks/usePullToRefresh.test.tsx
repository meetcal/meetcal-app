import React from "react";
import { act } from "react-test-renderer";

import { usePullToRefresh } from "@/hooks/usePullToRefresh";
import { deferred } from "@/test-support/async";
import { renderTree } from "@/test-support/render";

let pull!: ReturnType<typeof usePullToRefresh>;

function Harness({ refresh }: { refresh: () => Promise<unknown> }) {
  const value = usePullToRefresh(refresh);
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
    void pull.onRefresh();
    void pull.onRefresh();
  });
  expect(pull.refreshing).toBe(true);
  expect(refresh).toHaveBeenCalledTimes(1);

  await act(async () => {
    work.resolve();
  });
  expect(pull.refreshing).toBe(false);
  act(() => tree.unmount());
});

it("stops spinning when the refresh fails", async () => {
  const error = jest.spyOn(console, "error").mockImplementation(() => {});
  const failure = new Error("no answer");
  const tree = renderTree(<Harness refresh={() => Promise.reject(failure)} />);
  await act(async () => {
    await pull.onRefresh();
  });
  expect(pull.refreshing).toBe(false);
  expect(error).toHaveBeenCalledWith("Pull to refresh failed:", failure);
  error.mockRestore();
  act(() => tree.unmount());
});
