'use node';

import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import { typedKeys } from '../lib/json';
import { v } from 'convex/values';
import { errorMessage } from '../lib/errors';
import { internalAction, type ActionCtx } from '../_generated/server';
import { internal } from '../_generated/api';
import { fetchJson, requested, retrying, throttledOrTransient, type RetryPolicy } from './lib/http';
import { BrowserlessKeyError, BrowserlessQuotaError, ChallengeError, unblockedHtml } from './lib/browserless';
import { parsing, runScraper, SourceUnreadable } from './lib/sourceError';
import { sourcesFailed } from '../lib/cronAlerts';
import { classKey } from '../lib/normalize';
import type { RecordHolder } from './parse/holder';
import { IWF_PAGES, parseIwfWikitext, wikitextOf, wikitextUrl, type IwfRecord } from './parse/iwfRecords';
import { iwfSiteUrl, parseIwfSiteHtml } from './parse/iwfSite';

const WIKIPEDIA_USER_AGENT = 'MeetCal/1.0 (https://meetcal.app; https://github.com/meetcal/meetcal-app) iwf-world-records';
const WIKIPEDIA_TIMEOUT_MS = 15_000;
export const WIKIPEDIA_RETRY: RetryPolicy = { attempts: 4, delayMs: (attempt) => 2 ** attempt * 1000, retryIf: throttledOrTransient };

const IWF_TIMEOUT_MS = 60_000;
const IWF_BUDGET_MS = 5 * 60_000;
export const IWF_RETRY: RetryPolicy = {
  attempts: 2,
  delayMs: () => 2_000,
  retryIf: (error) => throttledOrTransient(error) || error instanceof ChallengeError,
};

const GENDERS = ['Men', 'Women'] as const;

const sitePage = (url: string, token: string, deadline: number) =>
  Effect.suspend(() => {
    const left = deadline - Date.now();
    if (left <= 0) return Effect.fail(new SourceUnreadable({ message: `iwf.sport took over ${IWF_BUDGET_MS / 60_000} minutes` }));
    return unblockedHtml(url, token, Math.min(IWF_TIMEOUT_MS, left));
  });

const fromIwfSite = Effect.fnUntraced(function* (token: string) {
  const deadline = Date.now() + IWF_BUDGET_MS;
  const records: IwfRecord[] = [];
  for (const age of typedKeys(IWF_PAGES)) {
    for (const gender of GENDERS) {
      const html = yield* retrying(sitePage(iwfSiteUrl(age, gender), token, deadline), IWF_RETRY);
      records.push(...(yield* parsing(() => parseIwfSiteHtml(html, age, gender))));
    }
  }
  return records;
});

const wikitext = Effect.fnUntraced(function* (page: string) {
  const read = requested(() => fetchJson(wikitextUrl(page), { timeoutMs: WIKIPEDIA_TIMEOUT_MS, headers: { 'User-Agent': WIKIPEDIA_USER_AGENT } }));
  const answer = yield* retrying(read, WIKIPEDIA_RETRY);
  return yield* parsing(() => wikitextOf(answer, page));
});

const fromWikipedia = Effect.fnUntraced(function* () {
  const records: IwfRecord[] = [];
  for (const age of typedKeys(IWF_PAGES)) {
    const text = yield* wikitext(IWF_PAGES[age]);
    records.push(...(yield* parsing(() => parseIwfWikitext(text, age))));
  }
  return records;
});

type StoredRecord = Partial<Record<'snatchRecord' | 'cjRecord' | 'totalRecord', number>> &
  Partial<Record<'snatchBy' | 'cjBy' | 'totalBy', RecordHolder>> & { ageCategory: string; gender: string; weightClass: string };

const LIFT_HOLDERS = [
  ['snatchRecord', 'snatchBy'],
  ['cjRecord', 'cjBy'],
  ['totalRecord', 'totalBy'],
] as const;

export function keepStoredHolders(records: readonly IwfRecord[], stored: readonly StoredRecord[]): IwfRecord[] {
  const byKey = new Map(stored.map((r) => [classKey(r), r]));
  return records.map((record) => {
    const before = byKey.get(classKey(record));
    if (!before) return record;
    const kept = { ...record };
    for (const [lift, holder] of LIFT_HOLDERS) {
      const storedHolder = before[holder];
      if (before[lift] === record[lift] && storedHolder) kept[holder] = storedHolder;
    }
    return kept;
  });
}

type Source = 'iwf.sport' | 'wikipedia';
type Found = { source: Source; records: IwfRecord[] };
type RunResult = { source: Source | 'skipped'; records: IwfRecord[]; inserted: number; updated: number; deleted: number; unchanged: number; changes: string[] };

const NOTHING = { inserted: 0, updated: 0, deleted: 0, unchanged: 0, changes: [] };
const SKIPPED: RunResult = { source: 'skipped', records: [], ...NOTHING };

function tokenRefused(refused: BrowserlessKeyError, wikipediaFailure?: unknown) {
  const failures = [{ source: 'browserless', error: refused.message }];
  if (wikipediaFailure !== undefined) failures.push({ source: 'wikipedia', error: errorMessage(wikipediaFailure) });
  return sourcesFailed('iwf-world-records read Wikipedia instead of iwf.sport', failures);
}

type SiteRead = { found?: Found; refused?: BrowserlessKeyError };

const readIwfSite = (token: string): Effect.Effect<SiteRead> =>
  fromIwfSite(token).pipe(
    Effect.map((records): SiteRead => ({ found: { source: 'iwf.sport', records } })),
    Effect.catch((error) =>
      Effect.sync((): SiteRead => {
        if (error instanceof BrowserlessQuotaError) console.log(`iwf-world-records: Browserless plan limit, using Wikipedia: ${error.message}`);
        else console.warn(`iwf-world-records: iwf.sport failed, using Wikipedia: ${error.message}`);
        return error instanceof BrowserlessKeyError ? { refused: error } : {};
      }),
    ),
  );

const store = Effect.fnUntraced(function* (ctx: ActionCtx, token: string | undefined, { source, records: read }: Found, dryRun: boolean | undefined) {
  let records = read;
  if (token && source === 'wikipedia') {
    const stored: StoredRecord[] = yield* Effect.promise(() => ctx.runQuery(internal.scrapers.queries.storedRecords, { recordType: 'IWF' }));
    records = keepStoredHolders(records, stored);
  }
  if (dryRun) return { source, records, ...NOTHING };
  const rows = records.map((r) => ({ recordType: 'IWF', ...r }));
  const result: Omit<RunResult, 'source' | 'records'> = yield* Effect.promise(() => ctx.runMutation(internal.ingest.replaceRecordSet, { recordType: 'IWF', rows }));
  return { source, records, ...result };
});

const storeWikipedia = (ctx: ActionCtx, token: string | undefined, dryRun: boolean | undefined) =>
  fromWikipedia().pipe(
    Effect.map((records): Found | undefined => ({ source: 'wikipedia', records })),
    Effect.catchIf(throttledOrTransient, (error) =>
      Effect.sync(() => {
        console.warn(`iwf-world-records: Wikipedia unavailable, run skipped and stored records kept: ${errorMessage(error)}`);
        return undefined;
      }),
    ),
    Effect.flatMap((found): Effect.Effect<RunResult> => (found ? store(ctx, token, found, dryRun) : Effect.succeed(SKIPPED))),
  );

const syncWorldRecords = Effect.fnUntraced(function* (ctx: ActionCtx, dryRun: boolean | undefined) {
  const token = process.env.BROWSERLESS_TOKEN;
  const { found, refused }: SiteRead = token ? yield* readIwfSite(token) : {};
  if (found) return yield* store(ctx, token, found, dryRun);
  if (!refused) return yield* storeWikipedia(ctx, token, dryRun);
  yield* storeWikipedia(ctx, token, dryRun).pipe(Effect.catchCause((cause) => Effect.fail(tokenRefused(refused, Cause.squash(cause)))));
  return yield* Effect.fail(tokenRefused(refused));
});

export const run = internalAction({
  args: { dryRun: v.optional(v.boolean()) },
  handler: async (ctx, { dryRun }): Promise<RunResult> => await runScraper(syncWorldRecords(ctx, dryRun)),
});
