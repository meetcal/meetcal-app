import { distinctLifts } from '../../convex/lib/performances';
import type { AthleteMeetResult } from '@/data/types/athletes';
import { attemptsOf, wasAttemptMade, wasAttemptTaken } from '@/lib/athletes';

export interface AttemptTally {
  makes: number;
  total: number;
  rate: number | null;
}

export interface AttemptRates {
  attempt1: AttemptTally;
  attempt2: AttemptTally;
  attempt3: AttemptTally;
}

export interface AthleteMakeRates {
  snatchMakeRate: number | null;
  cjMakeRate: number | null;
  totalSnatchAttempts: number;
  totalCJAttempts: number;
  snatchAttemptRates: AttemptRates;
  cjAttemptRates: AttemptRates;
}

type AttemptWeights = ReturnType<typeof attemptsOf>;

function tally(makes: number, total: number): AttemptTally {
  return { makes, total, rate: total > 0 ? (makes / total) * 100 : null };
}

export function rateAttemptSlot(attemptsPerResult: readonly AttemptWeights[], slot: 0 | 1 | 2): AttemptTally {
  let makes = 0;
  let taken = 0;
  for (const attempts of attemptsPerResult) {
    const attempt = attempts[slot];
    if (!wasAttemptTaken(attempt)) continue;
    taken++;
    if (wasAttemptMade(attempt)) makes++;
  }
  return tally(makes, taken);
}

function rateLift(attemptsPerResult: readonly AttemptWeights[]): {
  overall: AttemptTally;
  byAttempt: AttemptRates;
} {
  const attempt1 = rateAttemptSlot(attemptsPerResult, 0);
  const attempt2 = rateAttemptSlot(attemptsPerResult, 1);
  const attempt3 = rateAttemptSlot(attemptsPerResult, 2);
  return {
    overall: tally(
      attempt1.makes + attempt2.makes + attempt3.makes,
      attempt1.total + attempt2.total + attempt3.total,
    ),
    byAttempt: { attempt1, attempt2, attempt3 },
  };
}

export function calculateAthleteMakeRates(
  results: readonly AthleteMeetResult[],
): AthleteMakeRates {
  const performances = distinctLifts(results);
  const snatch = rateLift(performances.map((row) => attemptsOf(row, 'snatch')));
  const cj = rateLift(performances.map((row) => attemptsOf(row, 'cj')));
  return {
    snatchMakeRate: snatch.overall.rate,
    cjMakeRate: cj.overall.rate,
    totalSnatchAttempts: snatch.overall.total,
    totalCJAttempts: cj.overall.total,
    snatchAttemptRates: snatch.byAttempt,
    cjAttemptRates: cj.byAttempt,
  };
}
