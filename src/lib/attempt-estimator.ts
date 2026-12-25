import { LiftResult, AthleteMeetResult } from '@/data/types/athletes';
import { rateAttemptSlot } from '@/lib/athlete-make-rates';
import { attemptsOf, normalizeAthleteName, type Lift } from '@/lib/athletes';
import { deriveBestsFromResults } from '@/lib/year-bests';
import {
  ATTEMPT_HISTORY_YEARS,
  getHistoryCutoffDate,
  toMeetCalendarDate,
  utcCalendarDate,
} from '@/utils/dateTime';

const OPENER_SHARE_OF_BEST = 0.93;
const EXPECTED_SHARE_OF_ENTRY_TOTAL = 0.93;
const UNMEASURED_JUMP_KG = 3;

const LIFT_POLICY = {
  snatch: { shareOfTotal: 0.43, defaultJumpKg: 3 },
  cj: { shareOfTotal: 0.57, defaultJumpKg: 4 },
} as const satisfies Record<Lift, { shareOfTotal: number; defaultJumpKg: number }>;

type Jumps = { first: number; second: number };

type LiftHistory = { best: number | null; jumps: Jumps; makeRate: number };

type LiftEstimate = { weights: number[]; jumps: Jumps };

export interface AthleteAttemptEstimate {
  id: string;
  athleteName: string;
  snatchEstimates: number[];
  cjEstimates: number[];
  snatchAttemptsOut: number | null;
  cjAttemptsOut: number | null;
  averageSnatchIncrease: Jumps;
  averageCJIncrease: Jumps;
  snatchMakeRate: number;
  cjMakeRate: number;
  bestSnatch: number | null;
  bestCJ: number | null;
}

interface AttemptData {
  athleteIndex: number;
  weight: number;
  attemptNumber: number;
}

function roundedMean(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  return Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);
}

function jumpBetween(from: number | null | undefined, to: number | null | undefined): number[] {
  return from != null && to != null && from > 0 && to > 0 ? [Math.abs(to - from)] : [];
}

function liftHistory(rows: readonly AthleteMeetResult[], lift: Lift): LiftHistory {
  const attempts = rows.map((row) => attemptsOf(row, lift));
  const openers = rateAttemptSlot(attempts, 0);
  const bests = deriveBestsFromResults(rows);
  return {
    best: lift === 'snatch' ? bests.snatch_best : bests.cj_best,
    jumps: {
      first: roundedMean(attempts.flatMap(([one, two]) => jumpBetween(one, two))) ?? UNMEASURED_JUMP_KG,
      second: roundedMean(attempts.flatMap(([, two, three]) => jumpBetween(two, three))) ?? UNMEASURED_JUMP_KG,
    },
    makeRate: openers.total > 0 ? openers.makes / openers.total : 0,
  };
}

function sessionJumps(histories: readonly LiftHistory[], lift: Lift): Jumps {
  const jumps = histories.filter(({ best }) => best !== null).map((history) => history.jumps);
  const { defaultJumpKg } = LIFT_POLICY[lift];
  return {
    first: roundedMean(jumps.map(({ first }) => first)) ?? defaultJumpKg,
    second: roundedMean(jumps.map(({ second }) => second)) ?? defaultJumpKg,
  };
}

function openerFor(best: number | null, entryTotal: number, lift: Lift): number | null {
  if (best !== null) return Math.round(best * OPENER_SHARE_OF_BEST);
  if (!(entryTotal > 0)) return null;
  const expectedTotal = Math.round(entryTotal * EXPECTED_SHARE_OF_ENTRY_TOTAL);
  return Math.round(expectedTotal * LIFT_POLICY[lift].shareOfTotal);
}

function estimateLift(history: LiftHistory, session: Jumps, entryTotal: number, lift: Lift): LiftEstimate {
  const opener = openerFor(history.best, entryTotal, lift);
  if (opener === null) return { weights: [], jumps: history.jumps };
  const jumps = history.best === null ? session : history.jumps;
  const second = opener + jumps.first;
  return { weights: [opener, second, second + jumps.second], jumps };
}

function estimateLifts(
  histories: readonly LiftHistory[],
  athletes: readonly LiftResult[],
  lift: Lift,
): (LiftHistory & LiftEstimate)[] {
  const session = sessionJumps(histories, lift);
  return histories.map((history, index) => ({
    ...history,
    ...estimateLift(history, session, athletes[index]?.entryTotal ?? 0, lift),
  }));
}

function compareAttemptOrder(a: AttemptData, b: AttemptData): number {
  return (
    a.weight - b.weight ||
    a.attemptNumber - b.attemptNumber ||
    a.athleteIndex - b.athleteIndex
  );
}

function platformOrder(perAthlete: number[][]): AttemptData[] {
  const attempts: AttemptData[] = [];
  perAthlete.forEach((weights, athleteIndex) => {
    weights.forEach((weight, index) => {
      if (weight > 0) {
        attempts.push({ athleteIndex, weight, attemptNumber: index + 1 });
      }
    });
  });
  return attempts.sort(compareAttemptOrder);
}

function countAttemptsOut(order: AttemptData[], athleteIndex: number): number | null {
  const openerIndex = order.findIndex(
    (attempt) => attempt.athleteIndex === athleteIndex && attempt.attemptNumber === 1,
  );
  if (openerIndex === -1) return null;

  const beforeOpener = order.slice(0, openerIndex);
  let out = beforeOpener.length;
  beforeOpener.forEach((attempt, i) => {
    if (beforeOpener[i + 1]?.athleteIndex === attempt.athleteIndex) {
      out++;
    }
  });
  return out;
}

function calculateAttemptsOutForEstimates(estimates: AthleteAttemptEstimate[]): AthleteAttemptEstimate[] {
  const snatchOrder = platformOrder(estimates.map((estimate) => estimate.snatchEstimates));
  const cjOrder = platformOrder(estimates.map((estimate) => estimate.cjEstimates));

  return estimates.map((estimate, athleteIndex) => ({
    ...estimate,
    snatchAttemptsOut: countAttemptsOut(snatchOrder, athleteIndex),
    cjAttemptsOut: countAttemptsOut(cjOrder, athleteIndex),
  }));
}

export function sortEstimatesByAttemptsOut(
  estimates: readonly AthleteAttemptEstimate[],
): AthleteAttemptEstimate[] {
  return [...estimates].sort((a, b) => {
    if (a.snatchAttemptsOut === null || b.snatchAttemptsOut === null) {
      return (a.snatchAttemptsOut === null ? 1 : 0) - (b.snatchAttemptsOut === null ? 1 : 0);
    }
    return a.snatchAttemptsOut - b.snatchAttemptsOut;
  });
}

export function formatAttemptsOut(attemptsOut: number | null): string {
  if (attemptsOut === null) return "—";
  return `${attemptsOut} ${attemptsOut === 1 ? "attempt" : "attempts"} out`;
}

function normalizeDate(raw: string | null | undefined): string {
  if (!raw) return "";
  const calendarDate = toMeetCalendarDate(raw);
  if (calendarDate) return calendarDate;
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return raw;
  return utcCalendarDate(parsed);
}

function recentRowsByAthlete(rows: readonly AthleteMeetResult[]): Map<string, AthleteMeetResult[]> {
  const cutoffDate = getHistoryCutoffDate(ATTEMPT_HISTORY_YEARS);
  const byName = new Map<string, AthleteMeetResult[]>();
  for (const row of rows) {
    if (normalizeDate(row.date) < cutoffDate) continue;
    const key = normalizeAthleteName(row.name);
    const stored = byName.get(key);
    if (stored) stored.push(row);
    else byName.set(key, [row]);
  }
  return byName;
}

export function calculateEstimates(
  athletes: LiftResult[],
  athleteResults: AthleteMeetResult[],
): AthleteAttemptEstimate[] {
  const rowsByName = recentRowsByAthlete(athleteResults);
  const rowsPerAthlete = athletes.map(({ name }) => rowsByName.get(normalizeAthleteName(name)) ?? []);
  const estimated = (lift: Lift) =>
    estimateLifts(rowsPerAthlete.map((rows) => liftHistory(rows, lift)), athletes, lift);
  const snatches = estimated('snatch');
  const cleanAndJerks = estimated('cj');

  return calculateAttemptsOutForEstimates(
    athletes.flatMap((athlete, index): AthleteAttemptEstimate[] => {
      const snatch = snatches[index];
      const cj = cleanAndJerks[index];
      if (!snatch || !cj) return [];
      return [
        {
          id: athlete.memberId || athlete.name,
          athleteName: athlete.name,
          snatchEstimates: snatch.weights,
          cjEstimates: cj.weights,
          snatchAttemptsOut: null,
          cjAttemptsOut: null,
          averageSnatchIncrease: snatch.jumps,
          averageCJIncrease: cj.jumps,
          bestSnatch: snatch.best,
          bestCJ: cj.best,
          snatchMakeRate: snatch.makeRate,
          cjMakeRate: cj.makeRate,
        },
      ];
    }),
  );
}

export function generateAthleteNotes(estimate: AthleteAttemptEstimate): string {
  if (estimate.bestSnatch === null && estimate.bestCJ === null) {
    return "No data within the past 2 years. Estimates are based on entry total.";
  }

  const notes: string[] = [];

  const averageSnatchIncrease = Math.round(
    (estimate.averageSnatchIncrease.first + estimate.averageSnatchIncrease.second) / 2
  );

  const averageCJIncrease = Math.round(
    (estimate.averageCJIncrease.first + estimate.averageCJIncrease.second) / 2
  );

  if ((estimate.snatchEstimates[0] ?? 0) > 0) {
    notes.push(
      `${estimate.athleteName} typically takes ${averageSnatchIncrease}kg jumps in the Snatch, ${Math.round(estimate.snatchMakeRate * 100)}% opener make rate`
    );
  }

  if ((estimate.cjEstimates[0] ?? 0) > 0) {
    notes.push(
      `They take ${averageCJIncrease}kg jumps in the Clean & Jerk, ${Math.round(estimate.cjMakeRate * 100)}% opener make rate`
    );
  }

  return notes.length === 0 ? "No data available" : notes.join(". ") + ".";
}
