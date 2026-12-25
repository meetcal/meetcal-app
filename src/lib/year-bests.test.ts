import { deriveRowBests } from "@/lib/year-bests";

describe("deriveRowBests", () => {
  it("reads a recorded total of 0 as a bomb-out, not snatch + C&J", () => {
    expect(
      deriveRowBests({ snatch_best: 80, cj1: -100, cj2: -100, cj3: -100, cj_best: 0, total: 0 }),
    ).toEqual({ snatch_best: 80, cj_best: null, total: null });
  });

  it("sums a total only for a row without one, and only from two made lifts", () => {
    expect(deriveRowBests({ snatch1: 90, snatch2: -94, cj1: 110, total: null })).toEqual({
      snatch_best: 90,
      cj_best: 110,
      total: 200,
    });
    expect(deriveRowBests({ snatch_best: 90, cj1: -110, total: null })).toEqual({
      snatch_best: 90,
      cj_best: null,
      total: null,
    });
  });
});
