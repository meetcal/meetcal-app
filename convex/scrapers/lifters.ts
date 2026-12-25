'use node';

import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';

import { v, type ObjectType } from 'convex/values';
import type { AttemptFailed } from '../lib/effects';
import { internalAction, type ActionCtx } from '../_generated/server';
import { internal } from '../_generated/api';
import { MAX_LIFTER_SIGHTINGS, MAX_LINK_NAMES, MAX_QUEUED_RELINK_NAMES } from '../ingest';
import { MAX_LIFTER_NAME_LOOKUPS, type LifterName, type UnlinkedResult } from '../lifters';
import { sourcesFailed, type SourceFailure } from '../lib/cronAlerts';
import { DAY_MS, isoDateOf, isoDaysAfter } from '../lib/dates';
import { condenseSightings, isSport80Result, needsSourceHistories, SAME_MEET_TOLERANCE_DAYS, SOURCE_DATE_TOLERANCE_DAYS, type SourceResult } from '../lib/lifters';
import { chunks } from '../lib/concurrency';
import { logInLines } from '../lib/logLines';
import { backfillStateArgs, carryFailures, MAX_REPORTED_FAILURES, runBackfillStep, type BackfillStep } from './lib/backfill';
import type { RequestError } from './lib/http';
import { parsing, runScraper, SourceUnreadable, storing } from './lib/sourceError';
import { Sport80, Sport80HttpError, type RankingsReading, type Sport80Error } from './lib/sport80Api';
import { federationOfSiteId, sourceIdOf, sport80FederationArg, sport80FederationOf, SPORT80_FEDERATIONS, type Sport80Federation } from '../lib/sport80Sites';
import { formatAthleteResults, lifterSighting, rankingClasses, rankingClassIds, type LifterSighting, type RankingClass } from './parse/sport80';
import { clusterByDate } from '../lib/resultDates';
import { groupBy } from '../lib/groupBy';

export const SPORT80_CONCURRENCY = 4;
export const SIGHTINGS_PER_STORE = Math.min(100, MAX_LIFTER_SIGHTINGS);
export const NAMES_PER_LINK = Math.min(10, MAX_LINK_NAMES);
export const BACKFILL_CLASSES_PER_RUN = 30;
export const BACKFILL_RUN_BUDGET_MS = 3 * 60 * 1000;
export const BACKFILL_READ_STOP_MS = 6 * 60 * 1000;
export const NIGHTLY_READ_BUDGET_MS = 3 * 60 * 1000;
export const NIGHTLY_LINK_BUDGET_MS = 3 * 60 * 1000;
export const RECENT_INSERT_DAYS = 10;
export const IN_FLIGHT_WRITE_MS = 10 * 60 * 1000;
export const BACKFILL_FROM = '1900-01-01';

export type LinkCounts = { history: number; fit: number; unlinked: number; changed: number };

const NO_LINKS: LinkCounts = { history: 0, fit: 0, unlinked: 0, changed: 0 };

const addCounts = (a: LinkCounts, b: LinkCounts): LinkCounts => ({
  history: a.history + b.history,
  fit: a.fit + b.fit,
  unlinked: a.unlinked + b.unlinked,
  changed: a.changed + b.changed,
});

const today = () => isoDateOf(Date.now());

const readSightings = Effect.fnUntraced(function* (
  api: Sport80,
  federation: Sport80Federation,
  classes: readonly RankingClass[],
  from: string,
  to: string,
  failures: SourceFailure[],
  { deadline = Infinity, reading = {} }: { deadline?: number; reading?: RankingsReading } = {},
) {
  const unread = new Set<number>();
  let late = 0;
  const sightingsIn = (rankingClass: RankingClass) =>
    api.rankings(rankingClass.id, from, to, reading).pipe(
      Effect.flatMap((rows) =>
        parsing(() => {
          const sightings = rows.map((row) => lifterSighting(federation, row)).filter((s): s is LifterSighting => s !== null);
          if (rows.length > 0 && sightings.length === 0) throw new Error(`none of ${rows.length} rows readable (payload changed?)`);
          return sightings;
        }),
      ),
    );
  const readClass = Effect.fnUntraced(function* (rankingClass: RankingClass) {
    if (Date.now() >= deadline) {
      unread.add(rankingClass.id);
      late += 1;
      return [];
    }
    const sightings = yield* Effect.result(sightingsIn(rankingClass));
    if (Result.isSuccess(sightings)) return sightings.success;
    failures.push({ source: `rankings ${rankingClass.label} (class ${rankingClass.id})`, error: sightings.failure.message });
    unread.add(rankingClass.id);
    return [];
  });
  const read = yield* Effect.forEach(classes, readClass, { concurrency: SPORT80_CONCURRENCY });
  if (late > 0) failures.push({ source: 'rankings', error: `${late} of ${classes.length} classes not read in time; read on the next run` });
  return { sightings: read.flat(), unread, late };
});

export function byAthleteBatches(sightings: readonly LifterSighting[]): LifterSighting[][] {
  const byAthlete = groupBy(sightings, (sighting) => sighting.athleteId);
  const batches: LifterSighting[][] = [];
  let batch: LifterSighting[] = [];
  for (const group of byAthlete.values()) {
    if (batch.length > 0 && batch.length + group.length > SIGHTINGS_PER_STORE) {
      batches.push(batch);
      batch = [];
    }
    batch.push(...group);
  }
  if (batch.length > 0) batches.push(batch);
  return batches;
}

const storeSightings = Effect.fnUntraced(function* (ctx: ActionCtx, sightings: readonly LifterSighting[], queueRelinks: boolean) {
  const batches = yield* parsing(() => byAthleteBatches(condenseSightings(sightings)));
  const storeBatch = (batch: LifterSighting[]) => Effect.uninterruptible(storing((): Promise<unknown> => ctx.runMutation(internal.ingest.upsertLifters, { sightings: batch, queueRelinks })));
  yield* Effect.forEach(batches, storeBatch, { concurrency: SPORT80_CONCURRENCY, discard: true });
});

export const MISSING_ATHLETE_STATUS = 404;

const isMissingAthlete = (error: Sport80Error) => error instanceof Sport80HttpError && error.status === MISSING_ATHLETE_STATUS;

function readableHistory(athleteId: string, items: Record<string, unknown>[]): SourceResult[] {
  const rows = formatAthleteResults(federationOfSiteId(athleteId), items);
  const results: SourceResult[] = [];
  for (const row of rows) {
    if (row.name === null || row.age === null) continue;
    results.push({ date: row.date, meet: row.meet, age: row.age, total: row.total ?? 0, snatchBest: row.snatchBest ?? 0, cjBest: row.cjBest ?? 0 });
  }
  if (rows.length > 0 && results.length === 0) throw new Error(`none of its ${rows.length} history rows readable (payload changed?)`);
  return results;
}

const sourceHistory = (api: Sport80, athleteId: string): Effect.Effect<SourceResult[] | null, Sport80Error> =>
  api.athleteResults(sourceIdOf(athleteId)).pipe(
    Effect.flatMap((items) => parsing((): SourceResult[] | null => readableHistory(athleteId, items))),
    Effect.catchIf(isMissingAthlete, () => Effect.succeed(null)),
  );

type NameToLink = { nameKey: string; histories?: { athleteId: string; results: SourceResult[] }[] };

type Sport80Connections = Record<Sport80Federation, Effect.Effect<Sport80, RequestError | SourceUnreadable>>;

const connectOnce = (federation: Sport80Federation) => Effect.cached(Effect.suspend(() => Sport80.connect(federation)));

const connectEachOnce: Effect.Effect<Sport80Connections> = Effect.all({ USAW: connectOnce('USAW'), BWL: connectOnce('BWL') });

function warnLinkedByFitAlone(names: readonly Pick<LifterName, 'nameKey' | 'athleteIds'>[]): void {
  logInLines(
    `lifters: Sport80 has no such athlete, so these lifters' Sport80 results stay unlinked and other federations' are linked by fit:`,
    names.map((name) => `${name.nameKey} (athlete ${name.athleteIds.join(', ')})`),
    console.warn,
  );
}

type HistoryReads = { answered: boolean; allMissing: LifterName[] };

const newHistoryReads = (): HistoryReads => ({ answered: false, allMissing: [] });

const withHistories = Effect.fnUntraced(function* (
  sport80: Sport80Connections,
  name: LifterName,
  failures: SourceFailure[],
  reads: HistoryReads,
  deadline: number,
): Effect.fn.Return<NameToLink | null> {
  if (!needsSourceHistories(name.athleteIds.length, name.sport80Results)) return { nameKey: name.nameKey };
  const read: { athleteId: string; results: SourceResult[] | null }[] = [];
  for (const athleteId of name.athleteIds) {
    if (Date.now() >= deadline) return null;
    const history = yield* Effect.result(Effect.flatMap(sport80[federationOfSiteId(athleteId)], (api) => sourceHistory(api, athleteId)));
    if (Result.isFailure(history)) {
      failures.push({ source: `history of ${name.nameKey} (athlete ${athleteId})`, error: history.failure.message });
      return null;
    }
    if (history.success !== null) reads.answered = true;
    read.push({ athleteId, results: history.success });
  }
  const missing = read.filter((history) => history.results === null).map((history) => history.athleteId);
  if (missing.length === read.length && !reads.answered) {
    reads.allMissing.push(name);
    return null;
  }
  if (missing.length > 0) warnLinkedByFitAlone([{ nameKey: name.nameKey, athleteIds: missing }]);
  return { nameKey: name.nameKey, histories: read.map(({ athleteId, results }) => ({ athleteId, results: results ?? [] })) };
});

const queueFailedRelinks = (ctx: ActionCtx, nameKeys: readonly string[]) =>
  Effect.forEach(chunks(nameKeys, MAX_QUEUED_RELINK_NAMES), (batch) => storing((): Promise<unknown> => ctx.runMutation(internal.ingest.queueLifterRelinks, { nameKeys: batch })), { discard: true });

const linkResults = (ctx: ActionCtx, names: readonly NameToLink[], dryRun: boolean) =>
  storing((): Promise<LinkCounts & { stale: string[] }> => ctx.runMutation(internal.ingest.linkLifterResults, { names: [...names], dryRun }));

const relink = Effect.fnUntraced(function* (
  ctx: ActionCtx,
  sport80: Sport80Connections,
  names: readonly LifterName[],
  failures: SourceFailure[],
  dryRun: boolean,
  reads: HistoryReads,
  deadline: number,
) {
  let counts = NO_LINKS;
  const unfinished: string[] = [];
  for (const batch of chunks(names, NAMES_PER_LINK)) {
    if (Date.now() >= deadline) {
      unfinished.push(...batch.map((name) => name.nameKey));
      continue;
    }
    const prepared = yield* Effect.forEach(batch, (name) => withHistories(sport80, name, failures, reads, deadline), { concurrency: SPORT80_CONCURRENCY });
    const ready = prepared.filter((name): name is NameToLink => name !== null);
    unfinished.push(...batch.filter((_, i) => prepared[i] === null).map((name) => name.nameKey));
    if (ready.length === 0) continue;
    const result = yield* linkResults(ctx, ready, dryRun);
    for (const nameKey of result.stale) failures.push({ source: `links of ${nameKey}`, error: 'its lifters changed while their histories were read; queued for the next run' });
    unfinished.push(...result.stale);
    counts = addCounts(counts, result);
  }
  if (!dryRun && unfinished.length > 0) yield* queueFailedRelinks(ctx, unfinished);
  return counts;
});

const settleAllMissing = Effect.fnUntraced(function* (ctx: ActionCtx, reads: HistoryReads, failures: SourceFailure[], dryRun: boolean) {
  const names = reads.allMissing.splice(0);
  if (!reads.answered) {
    for (const name of names) {
      failures.push({ source: `histories of ${name.nameKey}`, error: `Sport80 answered ${MISSING_ATHLETE_STATUS} for every one of its lifters and no other history was read (the endpoint moved?)` });
    }
    return NO_LINKS;
  }
  let counts = NO_LINKS;
  warnLinkedByFitAlone(names);
  for (const batch of chunks(names, NAMES_PER_LINK)) {
    const ready = batch.map((name) => ({ nameKey: name.nameKey, histories: name.athleteIds.map((athleteId) => ({ athleteId, results: [] })) }));
    const result = yield* linkResults(ctx, ready, dryRun);
    for (const nameKey of result.stale) failures.push({ source: `links of ${nameKey}`, error: 'its lifters changed while their histories were read; queued for the next run' });
    if (!dryRun && result.stale.length > 0) yield* queueFailedRelinks(ctx, result.stale);
    counts = addCounts(counts, result);
  }
  return counts;
});

type UnlinkedPage = { rows: UnlinkedResult[]; cursor: string; isDone: boolean };

const readUnlinked = Effect.fnUntraced(function* (ctx: ActionCtx, insertedSince: number) {
  const rows: UnlinkedResult[] = [];
  let cursor: string | null = null;
  for (;;) {
    const position = { insertedSince, cursor };
    const page: UnlinkedPage = yield* storing((): Promise<UnlinkedPage> => ctx.runQuery(internal.lifters.unlinkedResultsPage, position));
    rows.push(...page.rows);
    if (page.isDone) return rows;
    cursor = page.cursor;
  }
});

const liftersOf = (ctx: ActionCtx, nameKeys: readonly string[]) =>
  Effect.forEach(chunks(nameKeys, MAX_LIFTER_NAME_LOOKUPS), (batch) => storing((): Promise<LifterName[]> => ctx.runQuery(internal.lifters.liftersByName, { nameKeys: batch }))).pipe(
    Effect.map((found) => found.flat()),
  );

const isRanked = (row: UnlinkedResult) => isSport80Result(row);

export function classesOfResults(rows: readonly UnlinkedResult[], classes: readonly RankingClass[]): { picked: RankingClass[]; unknown: string[] } {
  const ages = new Set(rows.filter(isRanked).map((row) => row.age).filter((age): age is string => age !== null));
  const wanted = new Set<number>();
  const unknown: string[] = [];
  for (const age of ages) {
    const ids = rankingClassIds(age, classes);
    if (ids.length === 0) unknown.push(age);
    for (const id of ids) wanted.add(id);
  }
  return { picked: classes.filter((c) => wanted.has(c.id)), unknown: unknown.sort() };
}

export type RankingsWindow = { federation: Sport80Federation; from: string; to: string; rows: UnlinkedResult[] };

export function rankingsWindows(rows: readonly UnlinkedResult[], todayIso: string): RankingsWindow[] {
  return SPORT80_FEDERATIONS.flatMap((federation) =>
    clusterByDate(
      rows.filter((row) => sport80FederationOf(row.federation) === federation),
      SAME_MEET_TOLERANCE_DAYS + SOURCE_DATE_TOLERANCE_DAYS,
    ).map(({ first, last, results }) => {
      const latest = isoDaysAfter(last, SOURCE_DATE_TOLERANCE_DAYS);
      return { federation, from: isoDaysAfter(first, -SAME_MEET_TOLERANCE_DAYS), to: latest < todayIso ? latest : todayIso, rows: results };
    }),
  );
}

const reported = (failures: readonly SourceFailure[]) => failures.slice(0, MAX_REPORTED_FAILURES);

type SightingsRead = { classes: number; sightings: number; unreadRows: UnlinkedResult[] };

const sightingsAround = Effect.fnUntraced(function* (
  sport80: Sport80Connections,
  windows: readonly RankingsWindow[],
  failures: SourceFailure[],
  store: (sightings: LifterSighting[]) => Effect.Effect<void, AttemptFailed | SourceUnreadable>,
  deadline: number,
) {
  const read: SightingsRead = { classes: 0, sightings: 0, unreadRows: [] };
  if (windows.length === 0) return read;
  const sites = new Map<Sport80Federation, { api: Sport80; classes: RankingClass[] }>();
  const siteOf = Effect.fnUntraced(function* (federation: Sport80Federation) {
    const known = sites.get(federation);
    if (known !== undefined) return known;
    const api = yield* sport80[federation];
    const table = yield* api.rankingsTable();
    const site = { api, classes: yield* parsing(() => rankingClasses(table)) };
    sites.set(federation, site);
    return site;
  });
  let skipped = 0;
  const unreachable = new Set<Sport80Federation>();
  for (const window of oldestStoredFirst(windows)) {
    if (Date.now() >= deadline) {
      read.unreadRows.push(...window.rows);
      skipped += 1;
      continue;
    }
    if (unreachable.has(window.federation)) {
      read.unreadRows.push(...window.rows);
      continue;
    }
    const site = yield* Effect.result(siteOf(window.federation));
    if (Result.isFailure(site)) {
      unreachable.add(window.federation);
      failures.push({ source: `${window.federation} rankings`, error: site.failure.message });
      read.unreadRows.push(...window.rows);
      continue;
    }
    const { api, classes: known } = site.success;
    const { picked, unknown } = classesOfResults(window.rows, known);
    for (const age of unknown) failures.push({ source: `rankings class ${JSON.stringify(age)}`, error: `no ${window.federation} Sport80 rankings class has this name, so its results are not linked` });
    const classRead = yield* readSightings(api, window.federation, picked, window.from, window.to, failures, { deadline });
    read.classes += picked.length - classRead.late;
    yield* store(classRead.sightings);
    read.sightings += classRead.sightings.length;
    read.unreadRows.push(
      ...window.rows.filter((row) => {
        if (row.age === null) return false;
        const ids = rankingClassIds(row.age, known);
        return ids.length === 0 || ids.some((id) => classRead.unread.has(id));
      }),
    );
  }
  if (skipped > 0) failures.push({ source: 'rankings', error: `${skipped} of ${windows.length} date windows not read in time; read on the next run` });
  return read;
});

const earliestStored = (window: RankingsWindow) => Math.min(...window.rows.map((row) => row.storedAt));

export function oldestStoredFirst(windows: readonly RankingsWindow[]): RankingsWindow[] {
  return [...windows].sort((a, b) => earliestStored(a) - earliestStored(b));
}

type LinkedRun = { unlinked: number; queued: number; deferred: number; classes: number; sightings: number; names: number; links: LinkCounts };

const linkRecent = Effect.fnUntraced(function* (ctx: ActionCtx, dryRun: boolean) {
  const now = Date.now();
  const lastComplete = yield* storing((): Promise<number | null> => ctx.runQuery(internal.lifters.lastCompleteRun, {}));
  const recordComplete = storing((): Promise<unknown> => ctx.runMutation(internal.lifters.recordCompleteRun, { startedAt: now }));
  const insertedSince = Math.max(now - RECENT_INSERT_DAYS * DAY_MS, (lastComplete ?? 0) - IN_FLIGHT_WRITE_MS);
  const rows = yield* readUnlinked(ctx, insertedSince);
  const failures: SourceFailure[] = [];
  const sport80 = yield* connectEachOnce;
  const windows = rankingsWindows(rows, isoDateOf(now));
  const store = (found: LifterSighting[]) => (dryRun ? Effect.void : storeSightings(ctx, found, true));
  const read = yield* sightingsAround(sport80, windows, failures, store, now + NIGHTLY_READ_BUDGET_MS).pipe(
    Effect.catch((error) =>
      Effect.sync((): SightingsRead => {
        failures.push({ source: 'rankings', error: error.message });
        return { classes: 0, sightings: 0, unreadRows: windows.flatMap((window) => window.rows) };
      }),
    ),
  );
  const { classes, sightings, unreadRows } = read;
  const queued = yield* storing((): Promise<string[]> => ctx.runQuery(internal.lifters.queuedRelinks, {}));
  const deferred = new Set(unreadRows.map((row) => row.nameKey));
  const nameKeys = [...new Set([...rows.map((row) => row.nameKey), ...queued])].filter((nameKey) => !deferred.has(nameKey));
  if (nameKeys.length === 0) {
    if (failures.length > 0) return yield* Effect.fail(sourcesFailed(`lifters: ${failures.length} problem(s), nothing linked`, reported(failures)));
    if (!dryRun) yield* recordComplete;
    const nothingLinked: LinkedRun = { unlinked: rows.length, queued: queued.length, deferred: deferred.size, classes, sightings, names: 0, links: NO_LINKS };
    return nothingLinked;
  }
  const names = yield* liftersOf(ctx, nameKeys);
  const reads = newHistoryReads();
  const relinked = yield* relink(ctx, sport80, names, failures, dryRun, reads, Date.now() + NIGHTLY_LINK_BUDGET_MS);
  const links = addCounts(relinked, yield* settleAllMissing(ctx, reads, failures, dryRun));
  console.log(
    `lifters: ${rows.length} unlinked results stored since ${new Date(insertedSince).toISOString()}, ${queued.length} names queued for relinking, ${classes} classes read, ${sightings} sightings, ${deferred.size} names left for the next run, ` +
      `${names.length} names relinked: ${links.history} by history, ${links.fit} by fit, ${links.unlinked} unlinked, ${links.changed} changed`,
  );
  if (failures.length > 0) return yield* Effect.fail(sourcesFailed(`lifters: ${failures.length} problem(s), the rest was linked`, reported(failures)));
  if (!dryRun) yield* recordComplete;
  const linked: LinkedRun = { unlinked: rows.length, queued: queued.length, deferred: deferred.size, classes, sightings, names: names.length, links };
  return linked;
});

export const run = internalAction({
  args: { dryRun: v.optional(v.boolean()) },
  handler: async (ctx, { dryRun }): Promise<LinkedRun> => await runScraper(linkRecent(ctx, dryRun ?? false)),
});

const linkCountsArg = v.object({ history: v.number(), fit: v.number(), unlinked: v.number(), changed: v.number() });

const backfillArgs = {
  federation: v.optional(sport80FederationArg),
  stage: v.optional(v.union(v.literal('rankings'), v.literal('link'))),
  offset: v.optional(v.number()),
  classIds: v.optional(v.array(v.number())),
  unreadClassIds: v.optional(v.array(v.number())),
  after: v.optional(v.string()),
  previewLinks: v.optional(v.boolean()),
  links: v.optional(linkCountsArg),
  ...backfillStateArgs,
};

type BackfillArgs = ObjectType<typeof backfillArgs>;
type NamesPage = { names: string[]; done: boolean; end: string };
type Backfilled = { links: LinkCounts; failureCount: number; failures: SourceFailure[] };

const backfillStep = Effect.fnUntraced(function* (ctx: ActionCtx, args: BackfillArgs): Effect.fn.Return<BackfillStep<BackfillArgs, Backfilled>, AttemptFailed | Sport80Error> {
  const failures: SourceFailure[] = [];
  const sport80 = yield* connectEachOnce;
  const carried = (links: LinkCounts) => {
    logInLines('lifters backfill: failed', failures.map(({ source, error }) => `${source}: ${error}`), console.warn);
    return {
      federation: args.federation,
      previewLinks: args.previewLinks,
      links,
      ...carryFailures(args, failures),
    };
  };
  const federation = args.federation ?? 'USAW';
  if ((args.stage ?? 'rankings') === 'rankings') {
    const api = yield* sport80[federation];
    const table = yield* api.rankingsTable();
    const all = yield* parsing(() => rankingClasses(table));
    const wanted = args.classIds === undefined ? null : new Set(args.classIds);
    const classes = wanted === null ? all : all.filter((c) => wanted.has(c.id));
    const offset = args.offset ?? 0;
    const slice = classes.slice(offset, offset + BACKFILL_CLASSES_PER_RUN);
    const startedAt = Date.now();
    const sightings: LifterSighting[] = [];
    const unread = new Set(args.unreadClassIds ?? []);
    const reading: RankingsReading = { deadline: startedAt + BACKFILL_READ_STOP_MS, wholeTables: true, retryDroppedConnections: true };
    let read = 0;
    while (read < slice.length && Date.now() - startedAt < BACKFILL_RUN_BUDGET_MS) {
      const batch = slice.slice(read, read + SPORT80_CONCURRENCY);
      const classRead = yield* readSightings(api, federation, batch, BACKFILL_FROM, today(), failures, { reading });
      sightings.push(...classRead.sightings);
      for (const id of classRead.unread) unread.add(id);
      read += batch.length;
    }
    yield* storeSightings(ctx, sightings, !args.previewLinks);
    const reached = offset + read;
    console.log(`lifters backfill: rankings classes ${offset + 1}-${reached} of ${classes.length}, ${sightings.length} sightings, ${failures.length} failed`);
    const links = args.links ?? NO_LINKS;
    const position = { ...carried(links), classIds: args.classIds, unreadClassIds: [...unread] };
    if (reached < classes.length) return { next: { ...position, stage: 'rankings', offset: reached } };
    if (unread.size > 0) {
      return {
        stop: {
          reason: `stopped before linking: the rankings of ${unread.size} weight class(es) could not be read, so no name was linked: a lifter only they name would be passed over`,
          resume: { federation: args.federation, previewLinks: args.previewLinks, links, stage: 'rankings', classIds: [...unread] },
        },
      };
    }
    return { next: { ...carried(links), stage: 'link', after: '' } };
  }
  const page = yield* storing((): Promise<NamesPage> => ctx.runQuery(internal.lifters.lifterNamesPage, { after: args.after ?? '', federation: args.federation }));
  const candidates = yield* liftersOf(ctx, page.names);
  const startedAt = Date.now();
  let links = args.links ?? NO_LINKS;
  let linked = 0;
  const reads = newHistoryReads();
  while (linked < candidates.length && Date.now() - startedAt < BACKFILL_RUN_BUDGET_MS) {
    const batch = candidates.slice(linked, linked + NAMES_PER_LINK);
    links = addCounts(links, yield* relink(ctx, sport80, batch, failures, args.previewLinks ?? false, reads, startedAt + BACKFILL_RUN_BUDGET_MS));
    linked += batch.length;
  }
  links = addCounts(links, yield* settleAllMissing(ctx, reads, failures, args.previewLinks ?? false));
  const shared = candidates.slice(0, linked).filter((name) => name.athleteIds.length > 1).length;
  console.log(`lifters backfill: linked ${linked} names (${shared} shared) after ${JSON.stringify(args.after ?? '')}; so far ${JSON.stringify(links)}`);
  if (linked < candidates.length) return { next: { ...carried(links), stage: 'link', after: candidates[linked - 1]?.nameKey ?? args.after ?? '' } };
  if (!page.done) return { next: { ...carried(links), stage: 'link', after: page.end } };
  return { done: carried(links) };
});

const backfillLinks = Effect.fnUntraced(function* (ctx: ActionCtx, args: BackfillArgs) {
  const done = yield* runBackfillStep({
    job: 'lifters',
    functionName: 'scrapers/lifters:backfill',
    args,
    step: (position) => backfillStep(ctx, position),
    schedule: (delayMs, next) => storing(() => ctx.scheduler.runAfter(delayMs, internal.scrapers.lifters.backfill, next)),
  });
  if (done === null) return;
  const { links, failureCount, failures } = done;
  console.log(`lifters backfill done${args.previewLinks ? ' (links previewed, not written)' : ''}: ${JSON.stringify(links)}, ${failureCount} failure(s)`);
  if (failureCount > 0) return yield* Effect.fail(sourcesFailed(`lifters backfill: ${failureCount} problem(s), the rest was stored`, failures));
});

export const backfill = internalAction({
  args: backfillArgs,
  handler: async (ctx, args): Promise<void> => await runScraper(backfillLinks(ctx, args)),
});
