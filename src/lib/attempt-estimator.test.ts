import {
  type AthleteAttemptEstimate,
  calculateEstimates,
  formatAttemptsOut,
  generateAthleteNotes,
  sortEstimatesByAttemptsOut,
} from "@/lib/attempt-estimator";
import type { LiftResult, AthleteMeetResult } from "@/data/types/athletes";
import {
  ATTEMPT_HISTORY_YEARS,
  getHistoryCutoffDate,
} from "@/utils/dateTime";
import { itemAt } from "@/test-support/checked-access";

const athlete = (overrides: Partial<LiftResult>): LiftResult => ({
  memberId: "1",
  name: "Test Athlete",
  age: 25,
  club: "",
  gender: "Men",
  weightClass: "89",
  entryTotal: 0,
  adaptive: false,
  ...overrides,
});

const recentDate = () => {
  const d = new Date();
  d.setMonth(d.getMonth() - 1);
  return d.toISOString().slice(0, 10);
};

const onlyEstimate = (athletes: LiftResult[], history: AthleteMeetResult[]) =>
  itemAt(calculateEstimates(athletes, history), 0);

const result = (overrides: Partial<AthleteMeetResult>): AthleteMeetResult => ({
  event_id: "e1",
  meet: "Meet",
  date: recentDate(),
  name: "Test Athlete",
  age: 25,
  body_weight: 88,
  snatch1: null,
  snatch2: null,
  snatch3: null,
  snatch_best: null,
  cj1: null,
  cj2: null,
  cj3: null,
  cj_best: null,
  total: null,
  ...overrides,
});

describe("calculateEstimates", () => {
  it("derives estimates from historical bests (93% opener + jumps)", () => {
    const history = [
      result({
        snatch1: 100,
        snatch2: 104,
        snatch3: 108,
        snatch_best: 108,
        cj1: 120,
        cj2: 125,
        cj3: 130,
        cj_best: 130,
      }),
    ];
    const estimate = onlyEstimate(
      [athlete({ name: "Test Athlete" })],
      history,
    );

    expect(estimate.bestSnatch).toBe(108);
    expect(estimate.bestCJ).toBe(130);
    expect(estimate.snatchEstimates[0]).toBe(Math.round(108 * 0.93));
    expect(estimate.snatchEstimates).toHaveLength(3);
    expect(estimate.averageSnatchIncrease.first).toBe(4);
    expect(estimate.averageSnatchIncrease.second).toBe(4);
  });

  it("falls back to entry total when there is no recent history", () => {
    const estimate = onlyEstimate(
      [athlete({ name: "No History", entryTotal: 200 })],
      [],
    );

    expect(estimate.bestSnatch).toBeNull();
    expect(estimate.bestCJ).toBeNull();
    const estimatedTotal = Math.round(200 * 0.93);
    expect(estimate.snatchEstimates[0]).toBe(Math.round(estimatedTotal * 0.43));
    expect(estimate.cjEstimates[0]).toBe(Math.round(estimatedTotal * 0.57));
  });

  it("matches athletes by normalized name (case/whitespace insensitive)", () => {
    const history = [result({ name: "  test   ATHLETE ", snatch_best: 100 })];
    const estimate = onlyEstimate(
      [athlete({ name: "Test Athlete" })],
      history,
    );
    expect(estimate.bestSnatch).toBe(100);
  });

  it("matches a roster name and result rows written in different Unicode forms (#268)", () => {
    const nfc = "José Núñez".normalize("NFC");
    const history = [result({ name: nfc, snatch_best: 100, cj_best: 120 })];
    const estimate = onlyEstimate(
      [athlete({ name: nfc.normalize("NFD") })],
      history,
    );
    expect(estimate.bestSnatch).toBe(100);
    expect(estimate.bestCJ).toBe(120);
  });
});

describe("best lift", () => {
  it("is the higher of the stored best and the attempts made, as Convex counts it", () => {
    const history = [
      result({ snatch_best: 100, snatch1: 100, snatch2: 105, snatch3: -110, cj_best: 140, cj1: 130 }),
    ];
    expect(onlyEstimate([athlete({})], history)).toMatchObject({ bestSnatch: 105, bestCJ: 140 });
  });
});

describe("default jumps", () => {
  it("are 3 kg for the snatch and 4 kg for the clean & jerk when a lifter has a best and no measured jump", () => {
    const estimate = onlyEstimate([athlete({})], [result({ snatch_best: 100, cj_best: 100 })]);
    expect(estimate.snatchEstimates).toEqual([93, 96, 99]);
    expect(estimate.cjEstimates).toEqual([93, 97, 101]);
  });

  it("do not enter the session's average, which a lifter without history gets", () => {
    const estimates = calculateEstimates(
      [athlete({ name: "Measured" }), athlete({ name: "Best Only" }), athlete({ name: "New", entryTotal: 100 })],
      [
        result({ name: "Measured", cj1: 100, cj2: 110, cj3: 120 }),
        result({ name: "Best Only", cj_best: 100 }),
      ],
    );
    expect(estimates.map(({ cjEstimates: [opener, second, third] }) => [
      Number(second) - Number(opener),
      Number(third) - Number(second),
    ])).toEqual([[10, 10], [4, 4], [10, 10]]);
  });
});

describe("attempts out", () => {
  const planned = (name: string, opener: number, second: number, third: number) =>
    result({
      name,
      snatch1: opener,
      snatch2: second,
      snatch3: third,
      snatch_best: Math.round(opener / 0.93),
    });

  const byName = (estimates: AthleteAttemptEstimate[], name: string) =>
    estimates.find((estimate) => estimate.athleteName === name)!;

  it("lifts a lower attempt number first at the same weight", () => {
    const estimates = calculateEstimates(
      [athlete({ name: "A" }), athlete({ name: "B" })],
      [planned("A", 80, 83, 86), planned("B", 83, 86, 89)],
    );
    expect(byName(estimates, "A").snatchEstimates).toEqual([80, 83, 86]);
    expect(byName(estimates, "B").snatchEstimates[0]).toBe(83);
    expect(byName(estimates, "A").snatchAttemptsOut).toBe(0);
    expect(byName(estimates, "B").snatchAttemptsOut).toBe(1);
  });

  it("keeps start-list order when weight and attempt number both tie", () => {
    const history = [planned("First", 80, 83, 86), planned("Second", 80, 83, 86)];
    const forward = calculateEstimates(
      [athlete({ name: "First" }), athlete({ name: "Second" })],
      history,
    );
    expect(byName(forward, "First").snatchAttemptsOut).toBe(0);
    expect(byName(forward, "Second").snatchAttemptsOut).toBe(1);

    const reversed = calculateEstimates(
      [athlete({ name: "Second" }), athlete({ name: "First" })],
      history,
    );
    expect(byName(reversed, "Second").snatchAttemptsOut).toBe(0);
    expect(byName(reversed, "First").snatchAttemptsOut).toBe(1);
  });

  it("counts an athlete following themselves as two attempts", () => {
    const estimates = calculateEstimates(
      [athlete({ name: "Light" }), athlete({ name: "Heavy" })],
      [planned("Light", 80, 83, 86), planned("Heavy", 100, 103, 106)],
    );
    expect(byName(estimates, "Heavy").snatchAttemptsOut).toBe(5);
  });

  it("is unknown, not zero, for an athlete with no estimated opener", () => {
    const estimates = calculateEstimates(
      [athlete({ name: "Known" }), athlete({ name: "Unknown", entryTotal: 0 })],
      [planned("Known", 80, 83, 86)],
    );
    expect(byName(estimates, "Unknown").snatchAttemptsOut).toBeNull();
    expect(byName(estimates, "Unknown").cjAttemptsOut).toBeNull();
    expect(byName(estimates, "Known").snatchAttemptsOut).toBe(0);
    expect(byName(estimates, "Known").cjAttemptsOut).toBeNull();
  });

  it("tells two athletes with the same name apart", () => {
    const estimates = calculateEstimates(
      [
        athlete({ memberId: "1", name: "Sam Lee", wso: "Carolina", age: 19, entryTotal: 100 }),
        athlete({ memberId: "2", name: "Sam Lee", wso: "Florida", entryTotal: 300 }),
      ],
      [],
    );
    expect(estimates.map((estimate) => estimate.snatchAttemptsOut)).toEqual([0, 5]);
    expect(estimates.map((estimate) => estimate.athleteLabel)).toEqual(["Sam Lee · Carolina", "Sam Lee · Florida"]);
  });

  it("labels athletes with the same name by only the details that separate them", () => {
    const labelsOf = (...entries: Parameters<typeof athlete>[0][]) =>
      calculateEstimates(entries.map((entry) => athlete({ name: "Sam", wso: "Florida", club: "East", age: 25, ...entry })), [])
        .map(({ athleteLabel }) => athleteLabel);
    expect(labelsOf({ memberId: "1" })).toEqual(["Sam"]);
    expect(labelsOf({ memberId: "1", age: 19 }, { memberId: "2" })).toEqual(["Sam · Junior", "Sam · Senior"]);
    expect(labelsOf({ memberId: "1" }, { memberId: "2", club: "West" })).toEqual(["Sam · East", "Sam · West"]);
    expect(labelsOf({ memberId: "1" }, { memberId: "2", wso: "Carolina" }, { memberId: "3", age: 19 })).toEqual([
      "Sam · Florida · Senior", "Sam · Carolina · Senior", "Sam · Florida · Junior",
    ]);
    expect(labelsOf({ memberId: "1" }, { memberId: "2" })).toEqual(["Sam #1", "Sam #2"]);
  });

  it("keeps repeated placeholder entries independently expandable without exposing their membership keys", () => {
    const entry = athlete({ memberId: "noid:sam", name: "Sam", wso: "Florida", club: "East" });
    const estimates = calculateEstimates([entry, entry, { ...entry, club: "West" }, athlete({ name: "Ada" })], []);
    expect(new Set(estimates.map(({ id }) => id))).toHaveProperty("size", 4);
    expect(estimates.map(({ athleteLabel }) => athleteLabel)).toEqual([
      "Sam · East #1", "Sam · East #2", "Sam · West", "Ada",
    ]);
  });
});

describe("sortEstimatesByAttemptsOut", () => {
  const estimate = (id: string, snatchAttemptsOut: number | null) =>
    ({ id, snatchAttemptsOut }) as AthleteAttemptEstimate;

  it("orders soonest first and puts unknown counts last, keeping ties stable", () => {
    const sorted = sortEstimatesByAttemptsOut([
      estimate("unknown-1", null),
      estimate("late", 6),
      estimate("first", 0),
      estimate("unknown-2", null),
      estimate("tie-a", 3),
      estimate("tie-b", 3),
    ]);
    expect(sorted.map((e) => e.id)).toEqual([
      "first",
      "tie-a",
      "tie-b",
      "late",
      "unknown-1",
      "unknown-2",
    ]);
  });
});

describe("formatAttemptsOut", () => {
  it("labels an unknown count with a dash", () => {
    expect(formatAttemptsOut(null)).toBe("—");
    expect(formatAttemptsOut(0)).toBe("0 attempts out");
    expect(formatAttemptsOut(1)).toBe("1 attempt out");
    expect(formatAttemptsOut(4)).toBe("4 attempts out");
  });
});

describe("opener make rates", () => {
  it("counts missed openers in the denominator", () => {
    const history = [
      result({ snatch1: -100, cj1: -120 }),
      result({ snatch1: 102, cj1: 122 }),
      result({ snatch1: -105, cj1: -125 }),
      result({ snatch1: 105, cj1: 125 }),
    ];
    const estimate = onlyEstimate(
      [athlete({ name: "Test Athlete" })],
      history,
    );
    expect(estimate.snatchMakeRate).toBeCloseTo(0.5);
    expect(estimate.cjMakeRate).toBeCloseTo(0.5);
  });

  it("reports 0 when every opener was missed", () => {
    const estimate = onlyEstimate(
      [athlete({ name: "Test Athlete" })],
      [result({ snatch1: -100, cj1: -120 })],
    );
    expect(estimate.snatchMakeRate).toBe(0);
    expect(estimate.cjMakeRate).toBe(0);
  });

  it("ignores meets where the opener was never taken", () => {
    const estimate = onlyEstimate(
      [athlete({ name: "Test Athlete" })],
      [result({ snatch1: null, cj1: 0 }), result({ snatch1: 100, cj1: 120 })],
    );
    expect(estimate.snatchMakeRate).toBe(1);
    expect(estimate.cjMakeRate).toBe(1);
  });
});

describe("generateAthleteNotes", () => {
  it("flags athletes with no historical data", () => {
    const estimate = onlyEstimate(
      [athlete({ name: "No History", entryTotal: 200 })],
      [],
    );
    expect(generateAthleteNotes(estimate)).toContain(
      "No data within the past 2 years",
    );
  });

  it("summarizes jumps and make rates when history exists", () => {
    const history = [
      result({
        snatch1: 100,
        snatch2: 104,
        snatch3: 108,
        snatch_best: 108,
        cj1: 120,
        cj2: 125,
        cj3: 130,
        cj_best: 130,
      }),
    ];
    const estimate = onlyEstimate(
      [athlete({ name: "Test Athlete" })],
      history,
    );
    const notes = generateAthleteNotes(estimate);
    expect(notes).toContain("Snatch");
    expect(notes).toContain("Clean & Jerk");
    expect(notes).toContain("%");
  });

  it("leaves out a jump and a make rate nobody measured", () => {
    const notesFor = (row: Partial<AthleteMeetResult>, entryTotal = 0) =>
      generateAthleteNotes(onlyEstimate([athlete({ entryTotal })], [result(row)]));

    expect(notesFor({ snatch_best: 100, cj_best: 130 })).toBe(
      "No attempts within the past 2 years. Estimates are based on best lifts.",
    );
    expect(notesFor({ snatch1: 100, cj1: 120, cj2: 126, cj3: -130 })).toBe(
      "Test Athlete has a 100% opener make rate in the Snatch. They take 6kg jumps in the Clean & Jerk, 100% opener make rate.",
    );
    expect(notesFor({ snatch1: 100, snatch2: 104 }, 230)).toBe(
      "Test Athlete typically takes 4kg jumps in the Snatch, 100% opener make rate.",
    );
    expect(notesFor({ cj1: 120, cj2: 125 }, 230)).toBe(
      "Test Athlete typically takes 5kg jumps in the Clean & Jerk, 100% opener make rate.",
    );
  });
});

describe("history window", () => {
  const lifted = (date: string): AthleteMeetResult =>
    result({
      date,
      snatch1: 100,
      snatch_best: 100,
      cj1: 120,
      cj_best: 120,
    });

  const bestsFor = (history: AthleteMeetResult[]) => {
    const estimate = onlyEstimate(
      [athlete({ name: "Test Athlete" })],
      history,
    );
    return estimate;
  };

  it("drops results older than the shared two-year cutoff", () => {
    const old = new Date();
    old.setUTCFullYear(old.getUTCFullYear() - 3);
    const estimate = bestsFor([lifted(old.toISOString().slice(0, 10))]);
    expect(estimate.snatchEstimates).toEqual([]);
    expect(estimate.cjEstimates).toEqual([]);
  });

  it("keeps a result dated exactly on the cutoff", () => {
    const cutoff = getHistoryCutoffDate(ATTEMPT_HISTORY_YEARS);
    expect(bestsFor([lifted(cutoff)]).snatchEstimates.length).toBeGreaterThan(0);
  });

  it("reads a timestamped date as its own calendar day, not the device's", () => {
    const cutoff = getHistoryCutoffDate(ATTEMPT_HISTORY_YEARS);
    expect(
      bestsFor([lifted(`${cutoff}T00:00:00`)]).snatchEstimates.length,
    ).toBeGreaterThan(0);
  });
});
