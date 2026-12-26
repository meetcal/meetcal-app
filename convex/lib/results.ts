import type { NamedTableInfo, OrderedQuery } from 'convex/server';
import { sameEditionDates, UNDATED_RESULT_DATE } from './dates';
import { isListOf, isRecord } from './json';
import type { DataModel, Doc } from '../_generated/dataModel';
import { groupBy } from './groupBy';
import { normalizeName } from './names';
import { RESULT_COLUMNS } from './shrinkGuard';
import { compareBytes } from './sort';
import { isValidIsoDate } from './validation';

export { UNDATED_RESULT_DATE };

export type ResultValues = Pick<Doc<'lifting_results'>, (typeof RESULT_COLUMNS)[number]>;

export const sameResultValues = (a: ResultValues, b: ResultValues) => RESULT_COLUMNS.every((field) => a[field] === b[field]);

type ResultIdentity = { meet: string; name: string; age?: string | null };

export const resultKey = (row: ResultIdentity) => JSON.stringify([row.meet, normalizeName(row.name), row.age ?? null]);

export function resultBatches<T extends ResultIdentity & { eventId: string }>(rows: T[], limit: number): T[][] {
  const batches: T[][] = [];
  let batch: T[] = [];
  for (const listed of groupBy(rows, (row) => JSON.stringify([row.eventId, normalizeName(row.name)])).values()) {
    const group = [...new Map(listed.map((row) => [JSON.stringify(row), row])).values()];
    if (group.length > limit) throw new Error(`ambiguous result group exceeds ${limit} rows for event ${group[0]?.eventId}`);
    if (batch.length + group.length > limit) {
      batches.push(batch);
      batch = [];
    }
    batch.push(...group);
  }
  if (batch.length) batches.push(batch);
  return batches;
}

export const unresolvedResult = (row: Pick<Doc<'lifting_results'>, 'identityConflict' | 'lifterId' | 'lifterMatch'>) => row.identityConflict !== undefined && !row.lifterId && row.lifterMatch !== 'manual';

const ATTEMPT_COLUMNS = ['snatch1', 'snatch2', 'snatch3', 'cj1', 'cj2', 'cj3'] as const;
const LEAST_ATTEMPTS_TO_TELL_A_REPEAT = 2;

const hasTellingNumbers = (row: ResultValues) =>
  (row.bodyWeight ?? 0) > 0 && (row.total ?? 0) > 0 && ATTEMPT_COLUMNS.filter((column) => (row[column] ?? 0) !== 0).length >= LEAST_ATTEMPTS_TO_TELL_A_REPEAT;

type EditionResult = ResultValues & Pick<Doc<'lifting_results'>, 'date' | 'eventId' | 'lifterMatch'>;

export const editionItRepeats = <T extends EditionResult>(row: EditionResult, named: readonly T[]): T | undefined =>
  hasTellingNumbers(row) ? named.find((other) => other.lifterMatch === 'history' && other.eventId !== row.eventId && !sameEditionDates(other.date, row.date) && sameResultValues(other, row)) : undefined;

export const matchedToName = (row: Pick<Doc<'lifting_results'>, 'lifterId' | 'lifterMatch'>) => row.lifterMatch === 'manual' && !row.lifterId;

export const saysNameShared = (row: Pick<Doc<'lifting_results'>, 'lifterId' | 'lifterMatch' | 'nameShared'>) => matchedToName(row) || (row.nameShared === true && !row.lifterId);

export const matchedByHandBefore = (row: Pick<Doc<'lifting_results'>, 'handMatched' | 'identityConflict' | 'lifterMatch'>) =>
  row.lifterMatch === 'manual' || row.identityConflict === 'reopened' || row.handMatched === true;

export const listedInSource = (row: Pick<Doc<'lifting_results'>, 'identityConflict'>) => row.identityConflict !== 'unmatched';

export const listedResults = (results: OrderedQuery<NamedTableInfo<DataModel, 'lifting_results'>>) =>
  results.filter((q) => q.neq(q.field('identityConflict'), 'unmatched'));

export const AMBIGUOUS_RESULTS_STEPS = 'resolve them with the steps in docs/backend.md (Ambiguous Results)';

export const ambiguousResults = (count: number) => `${count} ambiguous results preserved; ${AMBIGUOUS_RESULTS_STEPS}`;

export const refusedResults = (count: number) => `${count} results held back: they differ from the stored ones, and the table did not read whole. docs/backend.md (How data changes) says how to store them anyway`;

export const isDatedResult = (date: string) => date !== UNDATED_RESULT_DATE && isValidIsoDate(date);

export const isApiLiftingResults = (value: unknown): value is ApiLiftingResult[] =>
  isListOf((row: unknown): row is ApiLiftingResult => isRecord(row) && typeof row.name === 'string' && typeof row.meet === 'string' && typeof row.date === 'string')(value);

export type ApiLiftingResult = {
  id: number;
  event_id: string;
  federation: string;
  meet: string;
  date: string;
  name: string;
  age: string;
  body_weight: number;
  snatch1: number;
  snatch2: number;
  snatch3: number;
  snatch_best: number;
  cj1: number;
  cj2: number;
  cj3: number;
  cj_best: number;
  total: number;
  adaptive: boolean;
  lifter_id?: string;
  performance_id?: number;
  sole_lifter_id?: string;
  identity_conflict?: true;
  matched_to_name?: true;
  province?: string;
};

export function toApiLiftingResult(row: Doc<'lifting_results'>): ApiLiftingResult {
  return {
    id: row.legacyId ?? 0,
    event_id: row.eventId,
    federation: row.federation ?? '',
    meet: row.meet,
    date: row.date,
    name: row.name,
    age: row.age ?? '',
    body_weight: row.bodyWeight ?? 0,
    snatch1: row.snatch1 ?? 0,
    snatch2: row.snatch2 ?? 0,
    snatch3: row.snatch3 ?? 0,
    snatch_best: row.snatchBest ?? 0,
    cj1: row.cj1 ?? 0,
    cj2: row.cj2 ?? 0,
    cj3: row.cj3 ?? 0,
    cj_best: row.cjBest ?? 0,
    total: row.total ?? 0,
    adaptive: row.adaptive,
    ...(unresolvedResult(row) ? { identity_conflict: true } : {}),
    ...(matchedToName(row) ? { matched_to_name: true } : {}),
    ...(row.lifterId === undefined ? {} : { lifter_id: row.lifterId }),
    ...(row.soleLifterId === undefined ? {} : { sole_lifter_id: row.soleLifterId }),
  };
}

export type YearBests = { best_snatch: number; best_cj: number; best_total: number };

export const ZERO_BESTS: YearBests = { best_snatch: 0, best_cj: 0, best_total: 0 };

export type NamedBests = YearBests & { name: string };

export type BestsPoint = readonly [date: string, snatch: number, cj: number, total: number];

export function hasAnyBest(bests: YearBests): boolean {
  return bests.best_snatch > 0 || bests.best_cj > 0 || bests.best_total > 0;
}

export function bestsSince(points: Iterable<BestsPoint>, sinceDate: string): YearBests | null {
  let bests: YearBests | null = null;
  for (const [date, snatch, cj, total] of points) {
    if (date < sinceDate) continue;
    const b: YearBests = bests ?? ZERO_BESTS;
    bests = {
      best_snatch: Math.max(b.best_snatch, snatch),
      best_cj: Math.max(b.best_cj, cj),
      best_total: Math.max(b.best_total, total),
    };
  }
  return bests;
}

export function namedBests(names: readonly string[], bestsByKey: ReadonlyMap<string, YearBests>): NamedBests[] {
  return Array.from(new Set(names))
    .sort(compareBytes)
    .map((name) => ({ name, ...(bestsByKey.get(normalizeName(name)) ?? ZERO_BESTS) }));
}

export function accumulateBests(bests: YearBests, row: Doc<'lifting_results'>): YearBests {
  return {
    best_snatch: Math.max(
      bests.best_snatch,
      row.snatchBest ?? 0,
      row.snatch1 ?? 0,
      row.snatch2 ?? 0,
      row.snatch3 ?? 0,
    ),
    best_cj: Math.max(bests.best_cj, row.cjBest ?? 0, row.cj1 ?? 0, row.cj2 ?? 0, row.cj3 ?? 0),
    best_total: Math.max(bests.best_total, row.total ?? 0),
  };
}

export function compareNewestFirst(a: Doc<'lifting_results'>, b: Doc<'lifting_results'>): number {
  if (a.date !== b.date) return a.date < b.date ? 1 : -1;
  if (a.age !== b.age) return compareBytes(a.age ?? '', b.age ?? '');
  if (a.identityConflict || b.identityConflict) {
    if (!a.identityConflict) return -1;
    if (!b.identityConflict) return 1;
    return compareBytes(JSON.stringify(toApiLiftingResult(a)), JSON.stringify(toApiLiftingResult(b)));
  }
  return b._creationTime - a._creationTime;
}
