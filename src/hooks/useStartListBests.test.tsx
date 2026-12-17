import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import type { LiftResult } from "@/data/types/athletes";
import { getLastYearBestsBatch, preloadYearBests, type YearBests } from "@/lib/start-list-api";
import {
  usePreloadYearBests,
  useYearBestsForSort,
  YEAR_BESTS_PREFETCH_DELAY_MS,
  YEAR_BESTS_PREFETCH_NAME_CAP,
} from "./useStartListBests";
import { itemAt } from "@/test-support/checked-access";

jest.mock("@/lib/start-list-api", () => ({
  getLastYearBestsBatch: jest.fn(),
  preloadYearBests: jest.fn(),
}));

const lifter = (name: string) => ({ name }) as unknown as LiftResult;
const bests = (total: number): YearBests => ({ bestSnatch: 0, bestCJ: 0, bestTotal: total });
const scores = (rows: LiftResult[], total: number) =>
  Object.fromEntries(rows.map(({ name }) => [name, bests(total)]));

let result: Record<string, YearBests> = {};
function BestsHarness({ athletes, enabled }: { athletes: LiftResult[]; enabled: boolean }) {
  const value = useYearBestsForSort(athletes, enabled);
  React.useEffect(() => {
    result = value;
  });
  return null;
}

function PreloadHarness({ athletes, enabled = true }: { athletes: LiftResult[]; enabled?: boolean }) {
  usePreloadYearBests(athletes, enabled);
  return null;
}

let tree!: ReactTestRenderer;

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(getLastYearBestsBatch).mockResolvedValue({});
  result = {};
});

afterEach(() => {
  act(() => tree.unmount());
  jest.restoreAllMocks();
});

describe("useYearBestsForSort", () => {
  it("loads nothing until a best-lift sort is on", async () => {
    act(() => {
      tree = create(<BestsHarness athletes={[lifter("A")]} enabled={false} />);
    });
    expect(getLastYearBestsBatch).not.toHaveBeenCalled();
  });

  it("keeps a running sort lookup when typing narrows the list to names it already covers", async () => {
    const pending = Promise.withResolvers<Record<string, YearBests>>();
    jest.mocked(getLastYearBestsBatch).mockReturnValue(pending.promise);
    const athletes = [lifter("Jane"), lifter("John"), lifter("Alex")];
    act(() => {
      tree = create(<BestsHarness athletes={athletes} enabled />);
    });
    act(() => tree.update(<BestsHarness athletes={athletes.slice(0, 2)} enabled />));
    act(() => tree.update(<BestsHarness athletes={athletes.slice(1, 2)} enabled />));
    expect(getLastYearBestsBatch).toHaveBeenCalledTimes(1);

    await act(async () => pending.resolve({ John: bests(210) }));
    expect(result.John).toEqual(bests(210));
  });

  it("coalesces a widening search while more than one chunk of bests is in flight", async () => {
    const athletes = Array.from({ length: 300 }, (_, index) => lifter(`Athlete ${index}`));
    const pending = Promise.withResolvers<Record<string, YearBests>>();
    const first = athletes.slice(0, 150);
    const rest = athletes.slice(150);
    jest.mocked(getLastYearBestsBatch)
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(scores(rest, 250));
    act(() => {
      tree = create(<BestsHarness athletes={first} enabled />);
    });
    act(() => tree.update(<BestsHarness athletes={athletes.slice(0, 225)} enabled />));
    act(() => tree.update(<BestsHarness athletes={athletes} enabled />));
    expect(getLastYearBestsBatch).toHaveBeenCalledTimes(1);
    expect(result).toEqual({});

    await act(async () => pending.resolve(scores(first, 200)));
    expect(getLastYearBestsBatch).toHaveBeenCalledTimes(2);
    expect(getLastYearBestsBatch).toHaveBeenLastCalledWith(rest.map(({ name }) => name));
    expect(result).toEqual({ ...scores(first, 200), ...scores(rest, 250) });
  });

  it("reuses loaded rows across sorts and searches but checks a refreshed roster again", async () => {
    const athletes = [lifter("Jane"), lifter("John")];
    jest.mocked(getLastYearBestsBatch)
      .mockResolvedValueOnce({ Jane: bests(210), John: bests(205) })
      .mockResolvedValueOnce({ Jane: bests(215), John: bests(205) });
    await act(async () => {
      tree = create(<BestsHarness athletes={athletes} enabled />);
    });
    await act(async () => tree.update(<BestsHarness athletes={athletes.slice(0, 1)} enabled />));
    await act(async () => tree.update(<BestsHarness athletes={[...athletes]} enabled />));
    expect(getLastYearBestsBatch).toHaveBeenCalledTimes(1);
    expect(result.Jane).toEqual(bests(210));

    const refreshed = [lifter("Jane"), lifter("John")];
    await act(async () => tree.update(<BestsHarness athletes={refreshed} enabled />));
    expect(result.Jane).toEqual(bests(215));
  });

  it("loads the current selection if a smaller pending search fails", async () => {
    const pending = Promise.withResolvers<Record<string, YearBests>>();
    const john = lifter("John");
    const everyone = [john, lifter("Jane")];
    jest.mocked(getLastYearBestsBatch)
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ Jane: bests(220), John: bests(210) });
    act(() => {
      tree = create(<BestsHarness athletes={[john]} enabled />);
    });
    act(() => tree.update(<BestsHarness athletes={everyone} enabled />));
    await act(async () => pending.reject(new Error("offline")));
    expect(getLastYearBestsBatch).toHaveBeenLastCalledWith(["John", "Jane"]);
    expect(getLastYearBestsBatch).toHaveBeenCalledTimes(2);
    expect(result).toEqual({ Jane: bests(220), John: bests(210) });
  });

  it("reuses unsettled lookups when switching between two large groups", async () => {
    const first = Array.from({ length: 150 }, (_, index) => lifter(`A${index}`));
    const second = Array.from({ length: 150 }, (_, index) => lifter(`B${index}`));
    const a = Promise.withResolvers<Record<string, YearBests>>();
    const b = Promise.withResolvers<Record<string, YearBests>>();
    jest.mocked(getLastYearBestsBatch)
      .mockReturnValueOnce(a.promise)
      .mockReturnValueOnce(b.promise);
    act(() => {
      tree = create(<BestsHarness athletes={first} enabled />);
    });
    act(() => tree.update(<BestsHarness athletes={second} enabled />));
    act(() => tree.update(<BestsHarness athletes={[...first]} enabled />));
    expect(getLastYearBestsBatch).toHaveBeenCalledTimes(2);
    await act(async () => a.resolve(scores(first, 220)));
    await act(async () => b.resolve(scores(second, 230)));
    expect(result).toEqual(scores(first, 220));
    expect(getLastYearBestsBatch).toHaveBeenCalledTimes(2);
  });

  it("does not rank a previously filtered group ahead of athletes still being loaded", async () => {
    const pending = Promise.withResolvers<Record<string, YearBests>>();
    const john = lifter("John");
    jest.mocked(getLastYearBestsBatch)
      .mockResolvedValueOnce({ John: bests(210) })
      .mockReturnValueOnce(pending.promise);
    await act(async () => {
      tree = create(<BestsHarness athletes={[john]} enabled />);
    });
    expect(result.John).toEqual(bests(210));

    const everyone = [lifter("Jane"), john];
    act(() => tree.update(<BestsHarness athletes={everyone} enabled />));
    expect(getLastYearBestsBatch).toHaveBeenLastCalledWith(["Jane"]);
    expect(result).toEqual({});
    await act(async () => pending.resolve({ Jane: bests(250) }));
    expect(result).toEqual({ John: bests(210), Jane: bests(250) });
  });

  it("keeps known offline scores when widening fails and retries missing names on the next filter", async () => {
    const zoe = lifter("Zoe");
    const amy = lifter("Amy");
    const pending = Promise.withResolvers<Record<string, YearBests>>();
    jest.mocked(getLastYearBestsBatch)
      .mockResolvedValueOnce({ Zoe: bests(210) })
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ Amy: bests(230) });
    await act(async () => {
      tree = create(<BestsHarness athletes={[zoe]} enabled />);
    });
    act(() => tree.update(<BestsHarness athletes={[zoe, amy]} enabled />));
    expect(result).toEqual({});
    await act(async () => pending.reject(new Error("offline")));
    expect(result).toEqual({ Zoe: bests(210) });
    expect(getLastYearBestsBatch).toHaveBeenCalledTimes(2);

    await act(async () => tree.update(<BestsHarness athletes={[amy]} enabled />));
    expect(getLastYearBestsBatch).toHaveBeenLastCalledWith(["Amy"]);
    expect(result.Amy).toEqual(bests(230));
  });

  it("retries missing names once when a joined lookup only returns filtered-out scores", async () => {
    const zoe = lifter("Zoe");
    const others = [lifter("Amy"), lifter("Bill")];
    const pending = Promise.withResolvers<Record<string, YearBests>>();
    const recovered = { Amy: bests(230), Bill: bests(220) };
    jest.mocked(getLastYearBestsBatch)
      .mockResolvedValueOnce({ Zoe: bests(210) })
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(recovered);
    await act(async () => {
      tree = create(<BestsHarness athletes={[zoe]} enabled />);
    });
    act(() => tree.update(<BestsHarness athletes={[zoe, ...others]} enabled />));
    act(() => tree.update(<BestsHarness athletes={others} enabled />));
    expect(getLastYearBestsBatch).toHaveBeenCalledTimes(2);
    await act(async () => pending.reject(new Error("offline")));
    expect(getLastYearBestsBatch).toHaveBeenCalledTimes(3);
    expect(getLastYearBestsBatch).toHaveBeenLastCalledWith(["Amy", "Bill"]);
    expect(result).toEqual(recovered);
  });

  it("retries the same names after a failed sort lookup", async () => {
    const warning = jest.spyOn(console, "warn").mockImplementation(() => {});
    const athletes = [lifter("Jane")];
    jest.mocked(getLastYearBestsBatch)
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ Jane: bests(210) });
    await act(async () => {
      tree = create(<BestsHarness athletes={athletes} enabled />);
    });
    expect(result).toEqual({});
    expect(warning).toHaveBeenCalledTimes(1);
    act(() => tree.update(<BestsHarness athletes={athletes} enabled={false} />));
    await act(async () => tree.update(<BestsHarness athletes={athletes} enabled />));
    expect(result.Jane).toEqual(bests(210));
  });

  it("drops a batch for a roster that has since been replaced", async () => {
    const pending: ((value: Record<string, YearBests>) => void)[] = [];
    jest
      .mocked(getLastYearBestsBatch)
      .mockImplementation(() => new Promise((resolve) => pending.push(resolve)));
    const first = [lifter("Old"), lifter("Old")];
    act(() => {
      tree = create(<BestsHarness athletes={first} enabled />);
    });
    expect(getLastYearBestsBatch).toHaveBeenLastCalledWith(["Old"]);

    act(() => tree.update(<BestsHarness athletes={[lifter("New")]} enabled />));
    await act(async () => {
      itemAt(pending, 1)({ New: bests(200) });
    });
    await act(async () => {
      itemAt(pending, 0)({ Old: bests(100) });
    });
    expect(result).toEqual({ New: bests(200) });
  });
});

describe("usePreloadYearBests", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("warms a capped list of A-names after the list settles", () => {
    const roster = [
      lifter("Bob Smith"),
      ...Array.from({ length: YEAR_BESTS_PREFETCH_NAME_CAP + 5 }, (_, i) => lifter(`Al ${i}`)),
    ];
    act(() => {
      tree = create(<PreloadHarness athletes={roster} />);
    });
    expect(preloadYearBests).not.toHaveBeenCalled();
    act(() => jest.advanceTimersByTime(YEAR_BESTS_PREFETCH_DELAY_MS));
    const names = itemAt(jest.mocked(preloadYearBests).mock.calls, 0)[0];
    expect(names).toHaveLength(YEAR_BESTS_PREFETCH_NAME_CAP);
    expect(names).not.toContain("Bob Smith");
  });

  it("warms nothing for a non-subscriber: bests are premium on the server", () => {
    act(() => {
      tree = create(<PreloadHarness athletes={[lifter("Al")]} enabled={false} />);
    });
    act(() => jest.advanceTimersByTime(YEAR_BESTS_PREFETCH_DELAY_MS));
    expect(preloadYearBests).not.toHaveBeenCalled();
  });

  it("caps the warm to one bests request", () => {
    const { SMALL_ROWS_NAMES_CHUNK_SIZE } = jest.requireActual<
      typeof import("@/lib/api/results-api")
    >("@/lib/api/results-api");
    expect(YEAR_BESTS_PREFETCH_NAME_CAP).toBeLessThanOrEqual(SMALL_ROWS_NAMES_CHUNK_SIZE);
  });

  it("cancels the warm when the screen goes away first", () => {
    act(() => {
      tree = create(<PreloadHarness athletes={[lifter("Al")]} />);
    });
    act(() => tree.unmount());
    act(() => {
      tree = create(<PreloadHarness athletes={[]} />);
    });
    act(() => jest.advanceTimersByTime(YEAR_BESTS_PREFETCH_DELAY_MS));
    expect(preloadYearBests).not.toHaveBeenCalled();
  });
});
