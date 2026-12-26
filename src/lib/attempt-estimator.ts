import { groupBy } from '../../convex/lib/groupBy';
import { countedLifterOf, soleLifter } from '../../convex/lib/lifterKeys';
import { ATHLETE_LABEL_SEPARATOR, numberedLabels } from '../../convex/lib/names';
import { getAgeCategory } from '@/lib/start-list-utils';
import { rowsForRequest, rowsOfMembership } from '@/lib/athlete-results-route';
import { distinctLifts } from '../../convex/lib/performances';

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

const LIFT_POLICY = {
  snatch: { shareOfTotal: 0.43, defaultJumpKg: 3 },
  cj: { shareOfTotal: 0.57, defaultJumpKg: 4 },
} as const satisfies Record<Lift, { shareOfTotal: number; defaultJumpKg: number }>;

type Jumps = { first: number; second: number };

type MeasuredJumps = { first: number | null; second: number | null };

type LiftHistory = { best: number | null; jumps: MeasuredJumps; makeRate: number | null };

export interface AthleteAttemptEstimate {
  id: string;
  athleteName: string;
  athleteLabel?: string;
  snatchEstimates: number[];
  cjEstimates: number[];
  snatchAttemptsOut: number | null;
  cjAttemptsOut: number | null;
  averageSnatchIncrease: MeasuredJumps;
  averageCJIncrease: MeasuredJumps;
  snatchMakeRate: number | null;
  cjMakeRate: number | null;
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
      first: roundedMean(attempts.flatMap(([one, two]) => jumpBetween(one, two))),
      second: roundedMean(attempts.flatMap(([, two, three]) => jumpBetween(two, three))),
    },
    makeRate: openers.total > 0 ? openers.makes / openers.total : null,
  };
}

function withDefaults({ first, second }: MeasuredJumps, lift: Lift): Jumps {
  const { defaultJumpKg } = LIFT_POLICY[lift];
  return { first: first ?? defaultJumpKg, second: second ?? defaultJumpKg };
}

const measured = (jumps: readonly (number | null)[]): number[] => jumps.filter((jump) => jump !== null);

function sessionJumps(histories: readonly LiftHistory[], lift: Lift): Jumps {
  return withDefaults(
    {
      first: roundedMean(measured(histories.map(({ jumps }) => jumps.first))),
      second: roundedMean(measured(histories.map(({ jumps }) => jumps.second))),
    },
    lift,
  );
}

function openerFor(best: number | null, entryTotal: number, lift: Lift): number | null {
  if (best !== null) return Math.round(best * OPENER_SHARE_OF_BEST);
  if (!(entryTotal > 0)) return null;
  const expectedTotal = Math.round(entryTotal * EXPECTED_SHARE_OF_ENTRY_TOTAL);
  return Math.round(expectedTotal * LIFT_POLICY[lift].shareOfTotal);
}

function estimateWeights(history: LiftHistory, session: Jumps, entryTotal: number, lift: Lift): number[] {
  const opener = openerFor(history.best, entryTotal, lift);
  if (opener === null) return [];
  const jumps = history.best === null ? session : withDefaults(history.jumps, lift);
  const second = opener + jumps.first;
  return [opener, second, second + jumps.second];
}

function estimateLifts(
  histories: readonly LiftHistory[],
  athletes: readonly LiftResult[],
  lift: Lift,
): (LiftHistory & { weights: number[] })[] {
  const session = sessionJumps(histories, lift);
  return histories.map((history, index) => ({
    ...history,
    weights: estimateWeights(history, session, athletes[index]?.entryTotal ?? 0, lift),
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

function countedResults(history: AthleteMeetResult[], request: { name: string; membership: string }, hasNamesakeEntrant: boolean) {
  const matched = hasNamesakeEntrant ? rowsOfMembership(history, request.membership) : rowsForRequest(history, request);
  const lifter = soleLifter(matched);
  if (lifter !== null) return history.filter((row) => countedLifterOf(row) === lifter);
  return hasNamesakeEntrant ? [] : matched;
}

function distinguishingLabel(athlete: LiftResult, namesakes: readonly LiftResult[]): string {
  if (namesakes.length < 2) return athlete.name;
  const traits = [
    ({ wso }: LiftResult) => wso?.trim() ?? '',
    ({ age }: LiftResult) => getAgeCategory(age),
    ({ club }: LiftResult) => club.trim(),
  ];
  const distinctValues = (trait: (entrant: LiftResult) => string) => new Set(namesakes.map(trait)).size;
  const separating = traits.find((trait) => distinctValues(trait) === namesakes.length);
  const shown = separating ? [separating] : traits.filter((trait) => distinctValues(trait) > 1);
  return [athlete.name, ...shown.map((trait) => trait(athlete))].filter(Boolean).join(ATHLETE_LABEL_SEPARATOR);
}

function estimateProfiles(athletes: LiftResult[], results: readonly AthleteMeetResult[]) {
  const rows = recentRowsByAthlete(results);
  const names = groupBy(athletes, ({ name }) => normalizeAthleteName(name));
  const members = groupBy(athletes, ({ memberId }) => memberId);
  const sharedName = (name: string) => (names.get(normalizeAthleteName(name))?.length ?? 0) > 1;
  const hasNamesakeEntrant = (name: string, memberId: string) =>
    sharedName(name) && !(memberId && names.get(normalizeAthleteName(name))?.every((entry) => entry.memberId === memberId));
  const labels = numberedLabels(athletes.map((athlete) =>
    distinguishingLabel(athlete, names.get(normalizeAthleteName(athlete.name)) ?? [athlete])));
  return athletes.map(({ name, memberId }, index) => {
    const history = rows.get(normalizeAthleteName(name)) ?? [];
    const own = countedResults(history, { name, membership: memberId }, hasNamesakeEntrant(name, memberId));
    const id = members.get(memberId)?.length === 1 && memberId ? memberId : `entry:${index}`;
    return {
      id,
      label: labels[index],
      rows: distinctLifts(own),
    };
  });
}

export function calculateEstimates(
  athletes: LiftResult[],
  athleteResults: AthleteMeetResult[],
): AthleteAttemptEstimate[] {
  const profiles = estimateProfiles(athletes, athleteResults);
  const estimated = (lift: Lift) =>
    estimateLifts(profiles.map(({ rows }) => liftHistory(rows, lift)), athletes, lift);
  const snatches = estimated('snatch');
  const cleanAndJerks = estimated('cj');

  return calculateAttemptsOutForEstimates(
    athletes.flatMap((athlete, index): AthleteAttemptEstimate[] => {
      const snatch = snatches[index];
      const cj = cleanAndJerks[index];
      const profile = profiles[index];
      if (!snatch || !cj || !profile) return [];
      return [
        {
          id: profile.id,
          athleteLabel: profile.label,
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

function liftNote(
  jumps: MeasuredJumps,
  makeRate: number | null,
  { lift, name }: { lift: string; name: string | null },
): string | null {
  const jumpKg = roundedMean(measured([jumps.first, jumps.second]));
  const rate = makeRate === null ? null : `${Math.round(makeRate * 100)}% opener make rate`;
  if (jumpKg === null) {
    return rate && `${name ? `${name} has` : 'They have'} a ${rate} in the ${lift}`;
  }
  const habit = `${name ? `${name} typically takes` : 'They take'} ${jumpKg}kg jumps in the ${lift}`;
  return rate ? `${habit}, ${rate}` : habit;
}

export function generateAthleteNotes(estimate: AthleteAttemptEstimate): string {
  if (estimate.bestSnatch === null && estimate.bestCJ === null) {
    return "No data within the past 2 years. Estimates are based on entry total.";
  }

  const snatch = liftNote(estimate.averageSnatchIncrease, estimate.snatchMakeRate, {
    lift: 'Snatch',
    name: estimate.athleteName,
  });
  const cj = liftNote(estimate.averageCJIncrease, estimate.cjMakeRate, {
    lift: 'Clean & Jerk',
    name: snatch === null ? estimate.athleteName : null,
  });
  const notes = [snatch, cj].filter((note) => note !== null);
  return notes.length === 0
    ? 'No attempts within the past 2 years. Estimates are based on best lifts.'
    : `${notes.join('. ')}.`;
}
