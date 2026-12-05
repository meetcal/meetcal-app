import { LiftResult, AthleteMeetResult } from '@/data/types/athletes';
import {
  maxSuccessfulAttempt,
  normalizeAthleteName,
  wasAttemptMade,
  wasAttemptTaken,
} from '@/lib/athletes';
import {
  ATTEMPT_HISTORY_YEARS,
  getHistoryCutoffDate,
  toMeetCalendarDate,
  utcCalendarDate,
} from '@/utils/dateTime';

export interface AthleteAttemptEstimate {
  id: string;
  athleteName: string;
  snatchEstimates: number[];
  cjEstimates: number[];
  snatchAttemptsOut: number | null;
  cjAttemptsOut: number | null;
  averageSnatchIncrease: { first: number; second: number };
  averageCJIncrease: { first: number; second: number };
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

enum LiftType {
  Snatch = 'snatch',
  CleanJerk = 'cj'
}

function getSnatchBest(result: AthleteMeetResult): number | null {
  if (typeof result.snatch_best === "number" && result.snatch_best > 0) {
    return result.snatch_best;
  }
  return maxSuccessfulAttempt([result.snatch1, result.snatch2, result.snatch3]);
}

function getCJBest(result: AthleteMeetResult): number | null {
  if (typeof result.cj_best === "number" && result.cj_best > 0) {
    return result.cj_best;
  }
  return maxSuccessfulAttempt([result.cj1, result.cj2, result.cj3]);
}

function calculateAverageIncrease(
  results: AthleteMeetResult[],
  liftType: LiftType
): { first: number; second: number } {
  const firstToSecondIncreases: number[] = [];
  const secondToThirdIncreases: number[] = [];

  for (const result of results) {
    if (liftType === LiftType.Snatch) {
      if (result.snatch1 != null && result.snatch2 != null && result.snatch1 > 0 && result.snatch2 > 0) {
        firstToSecondIncreases.push(Math.abs(result.snatch2 - result.snatch1));
      }
      if (result.snatch2 != null && result.snatch3 != null && result.snatch2 > 0 && result.snatch3 > 0) {
        secondToThirdIncreases.push(Math.abs(result.snatch3 - result.snatch2));
      }
    } else {
      if (result.cj1 != null && result.cj2 != null && result.cj1 > 0 && result.cj2 > 0) {
        firstToSecondIncreases.push(Math.abs(result.cj2 - result.cj1));
      }
      if (result.cj2 != null && result.cj3 != null && result.cj2 > 0 && result.cj3 > 0) {
        secondToThirdIncreases.push(Math.abs(result.cj3 - result.cj2));
      }
    }
  }

  const avgFirstToSecond = firstToSecondIncreases.length === 0
    ? 3
    : Math.round(firstToSecondIncreases.reduce((a, b) => a + b, 0) / firstToSecondIncreases.length);

  const avgSecondToThird = secondToThirdIncreases.length === 0
    ? 3
    : Math.round(secondToThirdIncreases.reduce((a, b) => a + b, 0) / secondToThirdIncreases.length);

  return { first: avgFirstToSecond, second: avgSecondToThird };
}

function calculateMakeRates(results: AthleteMeetResult[]): { snatch: number; cj: number } {
  let snatchFirstAttempts = 0;
  let snatchFirstMakes = 0;
  let cjFirstAttempts = 0;
  let cjFirstMakes = 0;

  for (const result of results) {
    if (wasAttemptTaken(result.snatch1)) {
      snatchFirstAttempts++;
      if (wasAttemptMade(result.snatch1)) snatchFirstMakes++;
    }

    if (wasAttemptTaken(result.cj1)) {
      cjFirstAttempts++;
      if (wasAttemptMade(result.cj1)) cjFirstMakes++;
    }
  }

  const snatchRate = snatchFirstAttempts > 0 ? snatchFirstMakes / snatchFirstAttempts : 0.0;
  const cjRate = cjFirstAttempts > 0 ? cjFirstMakes / cjFirstAttempts : 0.0;

  return { snatch: snatchRate, cj: cjRate };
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

export function calculateEstimates(
  athletes: LiftResult[],
  athleteResults: AthleteMeetResult[]
): AthleteAttemptEstimate[] {
  const historyCutoffDate = getHistoryCutoffDate(ATTEMPT_HISTORY_YEARS);

  const tempEstimates: {
    athlete: LiftResult;
    history: AthleteMeetResult[];
    bestSnatch: number | null;
    bestCJ: number | null;
    avgSnatchIncrease: { first: number; second: number };
    avgCJIncrease: { first: number; second: number };
    snatchMakeRate: number;
    cjMakeRate: number;
  }[] = [];

  const historyByName = new Map<string, AthleteMeetResult[]>();
  for (const result of athleteResults) {
    if (normalizeDate(result.date) < historyCutoffDate) continue;
    const key = normalizeAthleteName(result.name);
    const rows = historyByName.get(key);
    if (rows) rows.push(result);
    else historyByName.set(key, [result]);
  }

  for (const athlete of athletes) {
    const athleteHistory = [...(historyByName.get(normalizeAthleteName(athlete.name)) ?? [])];

    const bestSnatchCandidates = athleteHistory
      .map((r) => getSnatchBest(r))
      .filter((v): v is number => v != null && v > 0);
    const bestCJCandidates = athleteHistory
      .map((r) => getCJBest(r))
      .filter((v): v is number => v != null && v > 0);
    const bestSnatch =
      bestSnatchCandidates.length > 0 ? Math.max(...bestSnatchCandidates) : null;
    const bestCJ =
      bestCJCandidates.length > 0 ? Math.max(...bestCJCandidates) : null;

    const avgSnatchIncrease = calculateAverageIncrease(athleteHistory, LiftType.Snatch);
    const avgCJIncrease = calculateAverageIncrease(athleteHistory, LiftType.CleanJerk);
    const makeRates = calculateMakeRates(athleteHistory);

    tempEstimates.push({
      athlete,
      history: athleteHistory,
      bestSnatch: bestSnatch && bestSnatch > 0 ? bestSnatch : null,
      bestCJ: bestCJ && bestCJ > 0 ? bestCJ : null,
      avgSnatchIncrease,
      avgCJIncrease,
      snatchMakeRate: makeRates.snatch,
      cjMakeRate: makeRates.cj
    });
  }

  const sessionSnatchJumps = tempEstimates
    .filter(e => e.bestSnatch !== null && e.bestSnatch > 0)
    .map(e => e.avgSnatchIncrease);

  const sessionCJJumps = tempEstimates
    .filter(e => e.bestCJ !== null && e.bestCJ > 0)
    .map(e => e.avgCJIncrease);

  const sessionAvgSnatchJump1to2 = sessionSnatchJumps.length === 0
    ? 3
    : Math.round(sessionSnatchJumps.reduce((sum, j) => sum + j.first, 0) / sessionSnatchJumps.length);

  const sessionAvgSnatchJump2to3 = sessionSnatchJumps.length === 0
    ? 3
    : Math.round(sessionSnatchJumps.reduce((sum, j) => sum + j.second, 0) / sessionSnatchJumps.length);

  const sessionAvgCJJump1to2 = sessionCJJumps.length === 0
    ? 4
    : Math.round(sessionCJJumps.reduce((sum, j) => sum + j.first, 0) / sessionCJJumps.length);

  const sessionAvgCJJump2to3 = sessionCJJumps.length === 0
    ? 4
    : Math.round(sessionCJJumps.reduce((sum, j) => sum + j.second, 0) / sessionCJJumps.length);

  const estimates: AthleteAttemptEstimate[] = [];

  for (const tempEstimate of tempEstimates) {
    const { athlete, bestSnatch, bestCJ, avgSnatchIncrease, avgCJIncrease, snatchMakeRate, cjMakeRate } = tempEstimate;

    let snatchEstimates: number[] = [];
    let cjEstimates: number[] = [];
    let finalAvgSnatchIncrease = avgSnatchIncrease;
    let finalAvgCJIncrease = avgCJIncrease;

    if (bestSnatch !== null && bestSnatch > 0) {
      const firstAttempt = Math.round(bestSnatch * 0.93);
      const secondAttempt = firstAttempt + avgSnatchIncrease.first;
      const thirdAttempt = secondAttempt + avgSnatchIncrease.second;
      snatchEstimates = [firstAttempt, secondAttempt, thirdAttempt];
    } else if (athlete.entryTotal > 0) {
      const estimatedTotal = Math.round(athlete.entryTotal * 0.93);
      const snatchOpener = Math.round(estimatedTotal * 0.43);
      const secondAttempt = snatchOpener + sessionAvgSnatchJump1to2;
      const thirdAttempt = secondAttempt + sessionAvgSnatchJump2to3;
      snatchEstimates = [snatchOpener, secondAttempt, thirdAttempt];
      finalAvgSnatchIncrease = { first: sessionAvgSnatchJump1to2, second: sessionAvgSnatchJump2to3 };
    }

    if (bestCJ !== null && bestCJ > 0) {
      const firstAttempt = Math.round(bestCJ * 0.93);
      const secondAttempt = firstAttempt + avgCJIncrease.first;
      const thirdAttempt = secondAttempt + avgCJIncrease.second;
      cjEstimates = [firstAttempt, secondAttempt, thirdAttempt];
    } else if (athlete.entryTotal > 0) {
      const estimatedTotal = Math.round(athlete.entryTotal * 0.93);
      const cjOpener = Math.round(estimatedTotal * 0.57);
      const secondAttempt = cjOpener + sessionAvgCJJump1to2;
      const thirdAttempt = secondAttempt + sessionAvgCJJump2to3;
      cjEstimates = [cjOpener, secondAttempt, thirdAttempt];
      finalAvgCJIncrease = { first: sessionAvgCJJump1to2, second: sessionAvgCJJump2to3 };
    }

    estimates.push({
      id: athlete.memberId || athlete.name,
      athleteName: athlete.name,
      snatchEstimates,
      cjEstimates,
      snatchAttemptsOut: null,
      cjAttemptsOut: null,
      averageSnatchIncrease: finalAvgSnatchIncrease,
      averageCJIncrease: finalAvgCJIncrease,
      bestSnatch,
      bestCJ,
      snatchMakeRate,
      cjMakeRate
    });
  }

  return calculateAttemptsOutForEstimates(estimates);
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
