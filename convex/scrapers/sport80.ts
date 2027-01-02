'use node';

import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';

import { v, type ObjectType } from 'convex/values';
import { internalAction, type ActionCtx } from '../_generated/server';
import { internal } from '../_generated/api';
import {
  eventDate,
  eventIdOf,
  eventName,
  formatResults,
  hasResultsRoute,
  eventSource,
  failingEventIds,
  isSourceOfEvent,
  MAX_ROLLING_EVENTS_A_NIGHT,
  pickNewestEvents,
  pickNightlyEvents,
  pickRequestedEvents,
  resultValues,
  type ResultRow,
} from './parse/sport80';
import { refusedResults, resultBatches } from '../lib/results';
import { originalOfCopiedEvent } from '../lib/copiedEvents';
import { computing } from '../lib/effects';
import { sourcesFailed, type SourceFailure } from '../lib/cronAlerts';
import { backfillStateArgs, carryFailures, runBackfillStep, type BackfillStep } from './lib/backfill';
import { NOT_REACHED, runBudget, type OutOfTime, type RunBudget } from './lib/budget';
import { Sport80, type Sport80Error } from './lib/sport80Api';
import { parsing, runScraper, storing } from './lib/sourceError';
import { siteIdOf, sport80FederationArg, SPORT80_SITES, type Sport80Federation } from '../lib/sport80Sites';

type Dict = Record<string, unknown>;

const READ_SHARE = 0.5;
const READ_DEADLINE_SHARE = 0.75;

const INGEST_BATCH = 200;

export const MAX_UNREADABLE_SHARE = 0.2;

export function tooManyUnreadable(unreadable: number, rows: number): boolean {
  return rows > 0 && unreadable > rows * MAX_UNREADABLE_SHARE;
}

const MAX_PRUNE_CALLS = 25;

const readable = (row: ResultRow) => typeof row.name === 'string' && row.name !== '' && (row.age === null || typeof row.age === 'string');

type MeetOutcome = { meet: string; eventId: string; rows: number; inserted: number; updated: number; unchanged: number; failed: number; deleted: number };
type RunResult = { meets: { eventId: string; meet: string; rows: ResultRow[]; notWhole?: string }[]; outcomes: MeetOutcome[]; failed: string[] };

export const MAX_INDEX_YEARS = 3;
const EARLIEST_INDEX_YEAR = 2000;

export function indexYears(asked: readonly number[] | undefined, only: readonly string[] | undefined, year: number): number[] {
  if (asked === undefined) return [year, year - 1];
  if (only === undefined) throw new Error('years reads older event indexes only for the events named in only');
  const years = [...new Set(asked)];
  if (years.length === 0 || years.length > MAX_INDEX_YEARS || years.some((y) => !Number.isInteger(y) || y < EARLIEST_INDEX_YEAR || y > year)) {
    throw new Error(`years must name 1 to ${MAX_INDEX_YEARS} years from ${EARLIEST_INDEX_YEAR} to ${year}, got ${JSON.stringify(asked)}`);
  }
  return years;
}

const runArgs = {
  federation: v.optional(sport80FederationArg),
  dryRun: v.optional(v.boolean()),
  only: v.optional(v.array(v.string())),
  years: v.optional(v.array(v.number())),
  continuing: v.optional(v.array(v.string())),
  allowShrink: v.optional(v.boolean()),
};

const syncResults = Effect.fnUntraced(function* (ctx: ActionCtx, { federation = 'USAW', dryRun, only, years: askedYears, continuing, allowShrink }: ObjectType<typeof runArgs>) {
  const year = new Date().getUTCFullYear();
  const years = yield* computing(() => indexYears(askedYears, only, year));
  const budget = runBudget();
  const api = yield* budget.beforeHardStop(Sport80.connect(federation));
  const failures: SourceFailure[] = [];
  const failed = () => failures.map(({ source, error }) => `${source}: ${error}`);
  const events: Dict[] = [];
  for (const y of years) {
    const index = yield* Effect.result(budget.beforeHardStop(api.eventIndex(y)));
    if (Result.isSuccess(index)) events.push(...index.success);
    else failures.push({ source: `event index ${y}`, error: index.failure.message });
  }
  const failedLastRun = storing((): Promise<string[]> => ctx.runQuery(internal.cronStatus.failedSources, { job: SPORT80_SITES[federation].resultsJob }));
  const knownNames: string[] = continuing ?? (only ? [] : yield* failedLastRun);
  const requested = only ?? (continuing === undefined ? undefined : failingEventIds(continuing));
  const stillFailing = requested === undefined ? failingEventIds(knownNames) : [];
  const nameOf = (id: string) => knownNames.find((source) => isSourceOfEvent(source, id)) ?? eventSource(null, id);
  const indexUnread = requested === undefined ? 'failed in the last run and the event index it is in could not be read, not synced' : 'asked for, but the event index it is in could not be read, not synced';
  const notRetried = (ids: readonly string[]) => ids.map((id) => ({ source: nameOf(id), error: indexUnread }));
  if (!events.length) return yield* Effect.fail(sourcesFailed('sport80: no events fetched', [...failures, ...notRetried(requested ?? stillFailing)]));

  let newest: Dict[];
  let unreadable: ReturnType<typeof pickNewestEvents>['unreadable'];
  if (requested) {
    const asked = pickRequestedEvents(events, requested);
    ({ picked: newest, unreadable } = asked);
    const indexes = years.filter((y) => !failures.some((f) => f.source === `event index ${y}`));
    for (const id of asked.missing) {
      failures.push({ source: nameOf(id), error: `${copiedFrom(federation, id) ?? `not in the event index read (${indexes.join(', ')})`}, not synced` });
    }
  } else {
    const nightly = pickNightlyEvents(events, Date.now(), { stillFailing });
    ({ newest, unreadable } = nightly);
    console.log(`sport80: reading ${nightly.recentCount} recent events, ${nightly.retriedCount} that failed last run and ${nightly.rollingCount} older ones due tonight`);
    if (failures.length > 0) failures.push(...notRetried(nightly.notInTheIndex));
    if (nightly.rollingLeftOut > 0) {
      failures.push({ source: 'rolling pass', error: `${nightly.rollingLeftOut} older events due tonight were not read (more than ${MAX_ROLLING_EVENTS_A_NIGHT}); raise ROLLING_NIGHTS in parse/sport80.ts` });
    }
  }
  const reported = new Set<string>();
  for (const { event, date, recent } of unreadable) {
    const source = eventSource(eventName(event) ?? '?', eventIdOf(event));
    const error = `unreadable date ${JSON.stringify(date)}, not synced`;
    if (reported.has(source)) continue;
    reported.add(source);
    if (recent) failures.push({ source, error });
    else console.warn(`sport80: ${source}: ${error}`);
  }

  const meets: RunResult['meets'] = [];
  const seen = new Set<string>();
  for (const event of newest) {
    const eventId = eventIdOf(event);
    const meet = eventName(event);
    if (!eventId || !meet || seen.has(eventId)) continue;
    seen.add(eventId);
    if (!hasResultsRoute(event) || (requested && !requested.includes(eventId))) continue;
    if (budget.spent(READ_SHARE)) {
      failures.push({ source: eventSource(meet, eventId), error: NOT_REACHED, notReached: true });
      continue;
    }
    const read = yield* readMeet(api, budget, federation, { eventId, meet, date: eventDate(event) }, failures);
    if (read !== null) meets.push(read);
  }
  for (const id of only ?? []) {
    if (meets.some((m) => m.eventId === id) || failures.some((f) => isSourceOfEvent(f.source, id))) continue;
    failures.push({ source: eventSource(null, id), error: `${copiedFrom(federation, id) ?? 'no results read (no results page, no meet name, or an empty table)'}, not synced` });
  }
  for (const failure of failed()) console.error(`sport80: ${failure}`);
  if (dryRun) {
    const preview: RunResult = { meets, outcomes: [], failed: failed() };
    return preview;
  }

  const outcomes: MeetOutcome[] = [];
  let storedCount = 0;
  for (const read of meets) {
    const stored = yield* storeMeet(ctx, budget, federation, read, allowShrink ?? false, failures);
    if (stored === null) continue;
    outcomes.push(stored.outcome);
    if (stored.stored) storedCount += 1;
  }

  const inserted = outcomes.filter((o) => o.inserted > 0).map((o) => o.meet);
  const updated = outcomes.filter((o) => o.inserted === 0 && o.updated > 0).map((o) => o.meet);
  const deleted = outcomes.reduce((sum, o) => sum + o.deleted, 0);
  console.log(`sport80: ${meets.length} meets, ${inserted.length} with new results, ${updated.length} updated, ${deleted} stale result(s) deleted`);
  if (failures.length) return yield* Effect.fail(sourcesFailed(`sport80: ${failures.length} problem(s), ${storedCount} of ${meets.length} meet(s) read were stored`, failures));
  const answer: RunResult = { meets, outcomes, failed: failed() };
  return answer;
});

export const run = internalAction({
  args: runArgs,
  handler: async (ctx, args): Promise<RunResult> => await runScraper(syncResults(ctx, args)),
});

type MeetRead = RunResult['meets'][number];
type WriteCounts = { inserted: number; updated: number; unchanged: number; ambiguous: number; refused: number };

function copiedFrom(federation: Sport80Federation, eventId: string): string | null {
  const original = originalOfCopiedEvent(siteIdOf(federation, eventId));
  return original === undefined ? null : `lists only event ${original}'s results (lib/copiedEvents.ts)`;
}

const readMeet = Effect.fnUntraced(function* (
  api: Sport80,
  budget: RunBudget,
  federation: Sport80Federation,
  { eventId, meet, date }: { eventId: string; meet: string; date: ReturnType<typeof eventDate> },
  failures: SourceFailure[],
) {
  const copied = copiedFrom(federation, eventId);
  if (copied !== null) {
    console.log(`sport80: ${eventSource(meet, eventId)}: ${copied}, not read`);
    return null;
  }
  const table = budget.beforeHardStop(api.eventResults(eventId), READ_DEADLINE_SHARE);
  const read = yield* Effect.result(
    table.pipe(
      Effect.flatMap(({ rows, notWhole }) =>
        parsing((): MeetRead | null => (rows.length === 0 ? null : { eventId, meet, rows: formatResults(federation, eventId, meet, date, rows), notWhole })),
      ),
    ),
  );
  if (Result.isSuccess(read)) return read.success;
  failures.push({ source: eventSource(meet, eventId), error: `${date}: ${read.failure.message}` });
  return null;
});

const storeMeet = Effect.fnUntraced(function* (
  ctx: ActionCtx,
  budget: RunBudget,
  federation: Sport80Federation,
  { eventId, meet, rows, notWhole }: MeetRead,
  allowShrink: boolean,
  failures: SourceFailure[],
) {
  const source = eventSource(meet, eventId);
  if (budget.spent()) {
    failures.push({ source, error: `read but not stored: ${NOT_REACHED}`, notReached: true });
    return null;
  }
  const outcome: MeetOutcome = { meet, eventId, rows: rows.length, inserted: 0, updated: 0, unchanged: 0, failed: 0, deleted: 0 };
  const valid = rows.filter(readable);
  outcome.failed = rows.length - valid.length;
  if (outcome.failed > 0) console.warn(`sport80: ${source}: ${outcome.failed} unreadable row(s) not stored`);
  if (tooManyUnreadable(outcome.failed, rows.length)) {
    failures.push({ source, error: `${outcome.failed} of ${rows.length} rows unreadable (payload changed?), those not stored` });
  }
  let ambiguous = 0;
  let refused = 0;
  const incomplete = !!notWhole || outcome.failed > 0;
  const writeRows = Effect.gen(function* () {
    const batches = yield* computing(() => resultBatches(valid.map(storedResult), INGEST_BATCH));
    for (const batch of batches) {
      yield* computing(() => budget.writeOnlyBeforeTheHardStop());
      const counts = yield* storing((): Promise<WriteCounts> => ctx.runMutation(internal.ingest.upsertLiftingResults, { allowShrink, incomplete, rows: batch }));
      outcome.inserted += counts.inserted;
      outcome.updated += counts.updated;
      outcome.unchanged += counts.unchanged;
      ambiguous += counts.ambiguous;
      refused += counts.refused;
    }
  });
  const written = yield* Effect.result(writeRows);
  if (Result.isFailure(written)) {
    failures.push({ source, error: `not stored: ${written.failure.message}` });
    return { outcome, stored: false };
  }
  const stored = valid.length > 0;
  if (ambiguous > 0) console.warn(`sport80: ${source}: ${ambiguous} result(s) wait for a lifter match`);
  if (refused > 0) failures.push({ source, error: refusedResults(refused) });
  if (outcome.failed > 0 || valid.length === 0) return { outcome, stored };
  if (notWhole) {
    failures.push({ source, error: `stale results not deleted: ${notWhole}` });
    return { outcome, stored };
  }
  const deleteStaleRows = Effect.gen(function* () {
    const keep = valid.map((row) => ({ meet: row.meet, name: row.name!, age: row.age, date: row.date }));
    const storedEventId = siteIdOf(federation, eventId);
    for (let call = 0; call < MAX_PRUNE_CALLS; call++) {
      yield* computing(() => budget.writeOnlyBeforeTheHardStop());
      const pruned = yield* storing(
        (): Promise<{ deleted: number; remaining: number; unresolved: number }> => ctx.runMutation(internal.ingest.pruneEventResults, { eventId: storedEventId, federation, keep, allowShrink }),
      );
      outcome.deleted += pruned.deleted;
      if (pruned.remaining === 0) {
        if (pruned.unresolved > 0) console.warn(`sport80: ${source}: ${pruned.unresolved} unresolved result(s) left the table and stay stored`);
        break;
      }
      if (pruned.deleted === 0 || call + 1 === MAX_PRUNE_CALLS) {
        failures.push({ source, error: `${pruned.remaining} stale results still awaiting deletion` });
        break;
      }
    }
  });
  const deleted = yield* Effect.result(deleteStaleRows);
  if (Result.isFailure(deleted)) failures.push({ source, error: `stale results not deleted: ${deleted.failure.message}` });
  return { outcome, stored };
});

function storedResult(row: ResultRow) {
  return {
    eventId: row.eventId,
    meet: row.meet,
    date: row.date,
    name: row.name!,
    age: row.age ?? undefined,
    ...resultValues(row),
    adaptive: row.adaptive,
    federation: row.federation,
  };
}

const backfillArgs = {
  federation: sport80FederationArg,
  fromYear: v.number(),
  year: v.optional(v.number()),
  offset: v.optional(v.number()),
  allowShrink: v.optional(v.boolean()),
  stored: v.optional(v.number()),
  ...backfillStateArgs,
};

type BackfillArgs = ObjectType<typeof backfillArgs>;

export function backfillEvents(events: readonly Dict[]): Dict[] {
  const byId = new Map<string, Dict>();
  for (const event of events) {
    const id = eventIdOf(event);
    if (id !== null && eventName(event) !== null && hasResultsRoute(event) && !byId.has(id)) byId.set(id, event);
  }
  return [...byId.values()].sort((a, b) => Number(eventIdOf(a)) - Number(eventIdOf(b)));
}

type Backfilled = { stored: number; failureCount: number; failures: SourceFailure[] };

const backfillStep = Effect.fnUntraced(function* (ctx: ActionCtx, args: BackfillArgs): Effect.fn.Return<BackfillStep<BackfillArgs, Backfilled>, OutOfTime | Sport80Error> {
  const { federation, fromYear } = args;
  const year = args.year ?? fromYear;
  const offset = args.offset ?? 0;
  const budget = runBudget();
  const failures: SourceFailure[] = [];
  const api = yield* budget.beforeHardStop(Sport80.connect(federation));
  const events = backfillEvents(yield* budget.beforeHardStop(api.eventIndex(year)));
  let reached = offset;
  let stored = args.stored ?? 0;
  while (reached < events.length && !budget.spent(READ_SHARE)) {
    const event = events[reached];
    reached += 1;
    const eventId = event === undefined ? null : eventIdOf(event);
    const meet = event === undefined ? null : eventName(event);
    if (event === undefined || eventId === null || meet === null) continue;
    const read = yield* readMeet(api, budget, federation, { eventId, meet, date: eventDate(event) }, failures);
    if (read === null) continue;
    const result = yield* storeMeet(ctx, budget, federation, read, args.allowShrink ?? false, failures);
    if (result?.stored) stored += 1;
  }
  for (const failure of failures) console.error(`sport80 backfill ${federation}: ${failure.source}: ${failure.error}`);
  console.log(`sport80 backfill ${federation}: ${year} events ${offset + 1}-${reached} of ${events.length}, ${stored} meets stored so far`);
  const carried = {
    federation,
    fromYear,
    allowShrink: args.allowShrink,
    stored,
    ...carryFailures(args, failures),
  };
  if (reached < events.length) return { next: { ...carried, year, offset: reached } };
  if (year < new Date().getUTCFullYear()) return { next: { ...carried, year: year + 1, offset: 0 } };
  return { done: carried };
});

const backfillResults = Effect.fnUntraced(function* (ctx: ActionCtx, args: BackfillArgs) {
  const done = yield* runBackfillStep({
    job: 'sport80',
    functionName: 'scrapers/sport80:backfill',
    args,
    step: (position) => backfillStep(ctx, position),
    schedule: (delayMs, next) => storing(() => ctx.scheduler.runAfter(delayMs, internal.scrapers.sport80.backfill, next)),
  });
  if (done === null) return;
  const { stored, failureCount, failures } = done;
  console.log(`sport80 backfill ${args.federation} done: ${stored} meets stored from ${args.fromYear} on, ${failureCount} failure(s)`);
  if (failureCount > 0) return yield* Effect.fail(sourcesFailed(`sport80 backfill ${args.federation}: ${failureCount} problem(s), the rest was stored`, failures));
});

export const backfill = internalAction({
  args: backfillArgs,
  handler: async (ctx, args): Promise<void> => await runScraper(backfillResults(ctx, args)),
});
