'use node';

import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';
import { v } from 'convex/values';
import { DAY_MS, isoDateOf } from '../lib/dates';
import { internalAction, type ActionCtx } from '../_generated/server';
import { internal } from '../_generated/api';
import type { AttemptFailed } from '../lib/effects';
import { paddedDate } from '../lib/meetStatus';
import { everyListedMeet } from './listedMeets';
import { fetchJson, requested, SLOW_SITE_TIMEOUT_MS, type RequestError, type RequestOptions } from './lib/http';
import { entriesEndpoint, entryFromRow, meetFromTitle, readEntriesTable, unstoredEntriesMessage, type Entry, type EntryRow } from './parse/entries';
import { parseDateRange, type WidgetRow } from './parse/meets';
import { sourcesFailed } from '../lib/cronAlerts';
import { entriesEventId, isFinishedNamesake } from '../lib/sport80Meets';
import { NOT_REACHED, runBudget, type RunBudget } from './lib/budget';
import { parsing, runScraper, SourceUnreadable, storing } from './lib/sourceError';

const entriesTable = Effect.fnUntraced(function* (url: string, retry: RequestOptions['retry']) {
  const answer = yield* requested((signal) => fetchJson(url, { timeoutMs: SLOW_SITE_TIMEOUT_MS, retry, signal }));
  return yield* parsing(() => readEntriesTable(answer));
});

export const entriesTitle = Effect.fnUntraced(function* (pageUrl: string, retry?: RequestOptions['retry']): Effect.fn.Return<string, RequestError | SourceUnreadable> {
  const endpoint = yield* parsing(() => entriesEndpoint(pageUrl));
  const { title } = yield* entriesTable(endpoint, retry);
  if (!title) return yield* new SourceUnreadable({ message: `no table title at ${endpoint}` });
  return meetFromTitle(title);
});

const listedEntries = Effect.fnUntraced(function* (pageUrl: string, meet: string, retry: RequestOptions['retry']) {
  const endpoint = yield* parsing(() => entriesEndpoint(pageUrl));
  const rows: EntryRow[] = [];
  let total = Infinity;
  for (let page = 0; rows.length < total && page < 50; page++) {
    const table = yield* entriesTable(`${endpoint}?data=1&p=${page}&l=100&sort=&d=asc&s=`, retry);
    total = table.total ?? 0;
    if (!table.data?.length) break;
    for (const row of table.data) rows.push(row);
  }
  const ids = new Set(rows.map((row) => row.id));
  if (rows.length !== total || ids.size !== rows.length) return yield* new SourceUnreadable({ message: `${meet}: read ${rows.length} rows (${ids.size} distinct) of ${total}` });
  return yield* parsing(() => rows.map((row) => entryFromRow(row, meet)));
});

export const TARGET_RETENTION_DAYS = 14;

export function targetExpired(endDate: string, now: number, days = TARGET_RETENTION_DAYS): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(endDate)) return false;
  return endDate < isoDateOf(now - days * DAY_MS);
}

const withKnownWsos = Effect.fnUntraced(function* (ctx: ActionCtx, entries: Entry[]) {
  const ids = entries.map((entry) => entry.memberId);
  const wsos: Record<string, string> = {};
  for (let i = 0; i < ids.length; i += 500) {
    Object.assign(wsos, yield* storing((): Promise<Record<string, string>> => ctx.runQuery(internal.scrapers.queries.memberWsos, { memberIds: ids.slice(i, i + 500) })));
  }
  return entries.map((entry): Entry => (wsos[entry.memberId] ? { ...entry, wso: wsos[entry.memberId] } : entry));
});

type StoredTarget = { meet: string; title: string; completedOn?: string };
type StoredMeet = { name: string; status: string; endDate: string; bySource: boolean };
type Listing = Effect.Effect<WidgetRow[], RequestError | SourceUnreadable>;

export const LISTING_BUDGET_MS = 60_000;

const someListedMeets: Listing = everyListedMeet.pipe(
  Effect.filterOrFail((rows) => rows.length > 0, () => new SourceUnreadable({ message: "Sport80's upcoming listing has no events" })),
);

const listingWithinItsBudget: Listing = Effect.timeoutOrElse(someListedMeets, {
  duration: LISTING_BUDGET_MS,
  orElse: () => Effect.fail(new SourceUnreadable({ message: `Sport80's upcoming listing took more than ${LISTING_BUDGET_MS / 1000} seconds` })),
});

const isListedForLater = Effect.fnUntraced(function* (meet: StoredMeet, eventId: string, listing: Listing) {
  const row = (yield* listing).find(({ id }) => id === eventId);
  if (!row) return false;
  const dates = parseDateRange(row.subtitle ?? '');
  return dates === null || dates.startDate > paddedDate(meet.endDate);
});

const storedTarget = Effect.fnUntraced(function* (ctx: ActionCtx, url: string, listing: Listing) {
  const title = yield* entriesTitle(url);
  const eventId = yield* parsing(() => entriesEventId(url));
  const stored = yield* storing((): Promise<StoredMeet | null> => ctx.runQuery(internal.scrapers.queries.entriesMeet, { sourceId: eventId, title }));
  if (!stored || (isFinishedNamesake(stored) && (yield* isListedForLater(stored, eventId, listing)))) {
    return yield* new SourceUnreadable({ message: unstoredEntriesMessage(title, eventId, url) });
  }
  const target: StoredTarget = { meet: stored.name, title, ...(stored.status === 'completed' ? { completedOn: stored.endDate } : {}) };
  return target;
});

export const knownEntries = (ctx: ActionCtx, url: string, meet: string, retry?: RequestOptions['retry']): Effect.Effect<Entry[], RequestError | SourceUnreadable | AttemptFailed> =>
  listedEntries(url, meet, retry).pipe(Effect.flatMap((entries) => withKnownWsos(ctx, entries)));

type MeetResult = {
  label: string;
  meet?: string;
  title?: string;
  entries?: number;
  inserted?: number;
  updated?: number;
  unchanged?: number;
  sessionSkipped?: number;
  notOnStartList?: number;
  rejected?: number;
  deleted?: number;
  sport80Listed?: boolean;
  withWso?: number;
  skipped?: string;
  error?: string;
  notReached?: boolean;
};

type Options = { dryRun?: boolean; only?: string[]; allowShrink?: boolean };
type Target = { label: string; url: string };
type EntryCounts = Required<Pick<MeetResult, 'inserted' | 'updated' | 'unchanged' | 'sessionSkipped' | 'notOnStartList' | 'rejected' | 'deleted'>>;

const syncTarget = Effect.fnUntraced(function* (ctx: ActionCtx, target: Target, result: MeetResult, budget: RunBudget, listing: Listing, { dryRun, allowShrink }: Options) {
  const stored = yield* budget.beforeHardStop(storedTarget(ctx, target.url, listing));
  result.meet = stored.meet;
  if (stored.title !== stored.meet) result.title = stored.title;
  if (stored.completedOn !== undefined) {
    result.skipped = 'meet completed';
    if (!dryRun && targetExpired(stored.completedOn, Date.now())) {
      yield* storing(() => ctx.runMutation(internal.scrapers.entryTargets.remove, { url: target.url }));
      yield* storing(() => ctx.runMutation(internal.ingest.forgetSport80Entrants, { meet: stored.meet }));
      result.skipped = `meet completed ${stored.completedOn}, target removed`;
    }
    return;
  }
  const entries = yield* budget.beforeHardStop(knownEntries(ctx, target.url, stored.meet));
  result.entries = entries.length;
  result.withWso = entries.filter((entry) => entry.wso).length;
  if (dryRun || entries.length === 0) return;
  const counts = yield* storing(
    (): Promise<EntryCounts> => ctx.runMutation(internal.ingest.upsertEntryAthletes, { meet: stored.meet, rows: entries, complete: true, ...(allowShrink ? { allowShrink } : {}) }),
  );
  Object.assign(result, counts);
  const listed = yield* storing((): Promise<{ published: boolean }> => ctx.runMutation(internal.ingest.recordSport80Entrants, { meet: stored.meet, rows: entries }));
  result.sport80Listed = listed.published;
});

const syncEntries = Effect.fnUntraced(function* (ctx: ActionCtx, options: Options) {
  const { dryRun, only } = options;
  const listed = yield* storing((): Promise<Target[]> => ctx.runQuery(internal.scrapers.entryTargets.list, {}));
  const targets = listed.filter((t) => !only || only.includes(t.label) || only.includes(t.url));
  const results: MeetResult[] = [];
  const budget = runBudget();
  const listing = yield* Effect.cached(listingWithinItsBudget);
  for (const target of targets) {
    const result: MeetResult = { label: target.label };
    results.push(result);
    if (budget.spent()) {
      result.error = NOT_REACHED;
      result.notReached = true;
      continue;
    }
    const synced = yield* Effect.result(syncTarget(ctx, target, result, budget, listing, options));
    if (Result.isFailure(synced)) {
      result.error = synced.failure.message;
      console.error(`entries (${target.label}): ${result.error}`);
    }
  }
  const failures = results.flatMap(({ label, error, notReached }) => (error === undefined ? [] : [{ source: label, error, notReached }]));
  if (failures.length && !dryRun) return yield* Effect.fail(sourcesFailed('entries', failures));
  return results;
});

export const run = internalAction({
  args: { dryRun: v.optional(v.boolean()), only: v.optional(v.array(v.string())), allowShrink: v.optional(v.boolean()) },
  handler: async (ctx, options): Promise<MeetResult[]> => await runScraper(syncEntries(ctx, options)),
});
