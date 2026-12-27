import React from "react";
import { act, create } from "react-test-renderer";

import { useLastYearBests } from "@/hooks/useLastYearBests";
import { loadBests } from "@/test-support/athlete-bests";

const mockWaitingToReconnect = new Set<() => void>();

jest.mock("@/lib/athlete-bests", () => jest.requireActual("@/test-support/athlete-bests"));
jest.mock("@/lib/networkUtils", () => ({
  ...jest.requireActual("@/test-support/mocked-network"),
  onReconnect: (retry: () => void) => {
    mockWaitingToReconnect.add(retry);
    return () => mockWaitingToReconnect.delete(retry);
  },
}));

const reconnect = () => act(async () => mockWaitingToReconnect.forEach((retry) => retry()));

const JANE = { name: "Jane Doe", memberId: "1" };

function Row({ isOpen }: { isOpen: boolean }) {
  return useLastYearBests(JANE, isOpen) === "failed" ? "failed" : "waiting";
}

it("asks again on reconnect while a failed row is open, and not once it has closed", async () => {
  globalThis.requestIdleCallback = (run) => {
    run({ didTimeout: false, timeRemaining: () => 1 });
    return 1;
  };
  globalThis.cancelIdleCallback = () => {};
  loadBests.mockRejectedValue(new Error("offline"));
  let row!: ReturnType<typeof create>;
  await act(async () => {
    row = create(<Row isOpen />);
  });
  expect(row.toJSON()).toBe("failed");

  await reconnect();
  expect(loadBests).toHaveBeenCalledTimes(2);

  await act(async () => row.update(<Row isOpen={false} />));
  await reconnect();
  expect(loadBests).toHaveBeenCalledTimes(2);
  act(() => row.unmount());
});
