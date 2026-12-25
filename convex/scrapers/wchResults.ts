'use node';

import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';
import type { FileFormat } from './lib/fileFormat';
import type { FunctionReturnType } from 'convex/server';
import { type ObjectType, v } from 'convex/values';
import { internalAction, type ActionCtx } from '../_generated/server';
import { internal } from '../_generated/api';
import { chunks } from '../lib/concurrency';
import { computing } from '../lib/effects';
import { sourcesFailed, type SourceFailure } from '../lib/cronAlerts';
import { NOT_REACHED, runBudget, type RunBudget } from './lib/budget';
import { fetchText, requested } from './lib/http';
import { decoding, parsing, runScraper, storing } from './lib/sourceError';
import { downloadWchFile, workbookHash } from './lib/wchDownload';
import { pdfRunLines } from './lib/pdf';
import { readLegacyWorkbook } from './lib/wchLegacyWorkbook';
import { readWorkbook } from './lib/xlsxRead';
import type { OwlcmsResults } from './parse/owlcms';
import { readWchBook, readWchWorkbook } from './parse/wchBooks';
import { isDue, matchSample, matchWindow, meetIdentity, meetTitle, storedResults, type LedgerEntry } from './parse/wchResults';
import { listFiles, type ResultFile } from './wchListings';
import { WCH_SOURCES, type WchSource } from '../lib/wch';

const READ_SHARE = 0.6;
const READ_DEADLINE_SHARE = 0.8;
const LEDGER_BATCH = 400;
const MAX_BACKFILL_LINKS = 60;
const BACKFILL_DELAY_MS = 5_000;
const MUTATION_TIMEOUT = /Function execution timed out|timed out performing too many system operations/i;

const wchSource = v.union(...WCH_SOURCES.map((source) => v.literal(source)));

type Settled = {
  url: string;
  source: string;
  status: 'stored' | 'empty' | 'mirror' | 'failed' | 'unreadable';
  eventId: string | null;
  meet: string | null;
  date: string | null;
  contentHash: string | null;
  results: { name: string; age: string }[];
  error?: string;
};

type ParsedFile = { file: ResultFile; contentHash: string; parsed: OwlcmsResults };

type SyncOutcome = { files: number; stored: number; failures: SourceFailure[]; notReached: number };

const pageText = (url: string) => requested((signal) => fetchText(url, { signal }));

const listedFiles = Effect.fnUntraced(function* (budget: RunBudget, sources: readonly WchSource[], failures: SourceFailure[]) {
  const byUrl = new Map<string, ResultFile>();
  for (const source of sources) {
    const listed = yield* Effect.result(budget.beforeHardStop(listFiles(source, pageText), READ_DEADLINE_SHARE));
    if (Result.isFailure(listed)) failures.push({ source: `listing ${source}`, error: listed.failure.message });
    else for (const file of listed.success) if (!byUrl.has(file.url)) byUrl.set(file.url, file);
  }
  return [...byUrl.values()];
});

const ledgerOf = Effect.fnUntraced(function* (ctx: ActionCtx, urls: readonly string[]) {
  const ledger = new Map<string, LedgerEntry>();
  for (const batch of chunks(urls, LEDGER_BATCH)) {
    const entries = yield* storing((): Promise<(LedgerEntry & { url: string })[]> => ctx.runQuery(internal.ingest.wchResultFiles, { urls: batch }));
    for (const { url, ...entry } of entries) ledger.set(url, entry);
  }
  return ledger;
});

const parsedFile = Effect.fnUntraced(function* (budget: RunBudget, file: ResultFile, format: FileFormat, bytes: Uint8Array, contentHash: string) {
  if (format === 'pdf') {
    const pages = yield* budget.beforeHardStop(decoding(() => pdfRunLines(bytes.slice(), { asDisplayed: true, includeY: true })), READ_DEADLINE_SHARE);
    const book: ParsedFile = { file, contentHash, parsed: yield* parsing(() => readWchBook(file, pages)) };
    return book;
  }
  return yield* parsing((): ParsedFile => {
    const sheets = format === 'xls' ? readLegacyWorkbook(bytes) : readWorkbook(bytes);
    return { file, contentHash: workbookHash(file.url, sheets, contentHash), parsed: readWchWorkbook(file, sheets) };
  });
});

type WritePolicy = { allowShrink: boolean; preserve: boolean };
type FileOutcome = { stored: boolean; failure?: SourceFailure };

const NOT_STORED: FileOutcome = { stored: false };

const settle = (ctx: ActionCtx, file: Settled, policy: WritePolicy) =>
  storing((): Promise<{ deleted: number; status: Settled['status'] }> => ctx.runMutation(internal.ingest.settleWchResultFile, { file, ...policy }));

const emptyFile = (file: ResultFile) => ({ url: file.url, source: file.source, eventId: null, meet: null, date: file.date, contentHash: null, results: [] });

const INTERNATIONAL_BOOK = /\b(?:IWF\b.*(?:world|mondia)|world masters championships|pan[ -]?american (?:masters )?championships)/i;
const isInternational = (file: ResultFile) => INTERNATIONAL_BOOK.test(file.title) || new URL(file.url).hostname === 'iwf.sport';

const syncFile = Effect.fnUntraced(function* (ctx: ActionCtx, budget: RunBudget, file: ResultFile, policy: WritePolicy) {
  const failed = (error: string) =>
    settle(ctx, { ...emptyFile(file), status: 'failed', error }, policy).pipe(
      Effect.map(({ status }): FileOutcome => ({ stored: false, failure: { source: file.url, error: status === 'unreadable' ? `${error} (given up on after repeated failures)` : error } })),
    );
  const unavailable = (error: string) => settle(ctx, { ...emptyFile(file), status: 'unreadable', error }, policy).pipe(Effect.as(NOT_STORED));
  if (yield* parsing(() => isInternational(file))) return yield* unavailable('international results book without a separate Canadian field');
  const download = yield* Effect.result(budget.beforeHardStop(downloadWchFile(file.url), READ_DEADLINE_SHARE));
  if (Result.isFailure(download)) return yield* failed(`not downloaded: ${download.failure.message}`);
  if ('unavailable' in download.success) return yield* unavailable(download.success.unavailable);
  const { bytes, format, contentHash } = download.success;
  const original = yield* storing((): Promise<string | null> => ctx.runQuery(internal.ingest.finalWchFileWithHash, { contentHash }));
  if (original !== null) {
    yield* settle(ctx, { ...emptyFile(file), contentHash, status: 'mirror', error: `same file as ${original}` }, policy);
    return NOT_STORED;
  }
  const part = yield* Effect.result(parsedFile(budget, file, format, bytes, contentHash));
  if (Result.isFailure(part)) return yield* failed(`not read as ${format}: ${part.failure.message}`);
  return yield* syncPart(ctx, budget, part.success, policy);
});

type FileContext = FunctionReturnType<typeof internal.ingest.wchFileContext>;

const syncPart = Effect.fnUntraced(function* (ctx: ActionCtx, budget: RunBudget, { file, contentHash, parsed }: ParsedFile, policy: WritePolicy) {
  const draft = yield* parsing(() => storedResults(parsed.results, { eventId: '', meet: '', date: '' }));
  if (draft.length === 0) {
    yield* settle(ctx, { ...emptyFile(file), contentHash, status: 'empty' }, policy);
    return NOT_STORED;
  }
  const asked = yield* parsing(() => {
    const identity = meetIdentity(file, parsed, contentHash);
    return {
      preserve: policy.preserve,
      url: file.url,
      source: file.source,
      contentHash,
      identity: identity === null ? null : { eventId: identity.eventId, meet: identity.title, date: identity.date },
      results: draft.map((row) => ({ name: row.name, age: row.age })),
      sample: matchSample(draft),
      window: matchWindow(identity, meetTitle(file.title)),
    };
  });
  const context = yield* storing((): Promise<FileContext> => ctx.runQuery(internal.ingest.wchFileContext, asked));
  if (context.refusal !== null && !policy.allowShrink) {
    const refused: FileOutcome = { stored: false, failure: { source: file.url, error: context.refusal } };
    return refused;
  }
  if (context.mirrorOf !== null) {
    yield* settle(ctx, { ...emptyFile(file), contentHash, status: 'mirror', error: `same file as ${context.mirrorOf}` }, policy);
    return NOT_STORED;
  }
  if (context.event === null) {
    const error = 'neither the file nor its listing dates the meet, and no stored meet holds its lifters';
    yield* settle(ctx, { ...emptyFile(file), contentHash, status: 'unreadable', error }, policy);
    return NOT_STORED;
  }
  const { eventId, meet, date } = context.event;
  const rows = draft.map((row) => ({ ...row, eventId, meet, date }));
  const results = rows.map((row) => ({ name: row.name, age: row.age }));
  const entry = { url: file.url, source: file.source, status: 'stored' as const, eventId, meet, date, contentHash, results };
  const write = computing(() => budget.writeOnlyBeforeTheHardStop()).pipe(
    Effect.andThen(storing((): Promise<unknown> => ctx.runMutation(internal.ingest.settleWchResultFile, { file: entry, rows, ...policy }))),
  );
  yield* write.pipe(Effect.catchIf((error) => MUTATION_TIMEOUT.test(error.message), () => write));
  const stored: FileOutcome = { stored: true };
  return stored;
});

const newestFirst = (a: ResultFile, b: ResultFile) => (b.date ?? '').localeCompare(a.date ?? '');

type SyncOptions = { sources: readonly WchSource[]; only?: readonly string[]; allowShrink: boolean; checkedSince?: number };

function reportUnavailable(listed: ResultFile[], only: readonly string[], ledger: Map<string, LedgerEntry>, failures: SourceFailure[]) {
  const urls = new Set(listed.map((file) => file.url));
  for (const source of new Set(only)) {
    if (!urls.has(source)) failures.push({ source, error: 'asked for, but no listing read links it' });
    else if (ledger.get(source)?.final) failures.push({ source, error: 'asked for, but its stored results are final' });
  }
}

const syncFiles = Effect.fnUntraced(function* (ctx: ActionCtx, { sources, only, allowShrink, checkedSince }: SyncOptions) {
  const budget = runBudget();
  const failures: SourceFailure[] = [];
  const listed = yield* listedFiles(budget, sources, failures);
  const ledger = yield* ledgerOf(ctx, listed.map((file) => file.url));
  if (only) reportUnavailable(listed, only, ledger, failures);
  const now = Date.now();
  const readable = (file: ResultFile) => (only ? only.includes(file.url) && !ledger.get(file.url)?.final : isDue(ledger.get(file.url), now, checkedSince));
  const due = listed.filter(readable).sort(newestFirst);
  let stored = 0;
  let notReached = 0;
  for (const file of due) {
    if (budget.spent(READ_SHARE)) {
      failures.push({ source: file.url, error: NOT_REACHED, notReached: true });
      notReached += 1;
      continue;
    }
    const synced = yield* Effect.result(syncFile(ctx, budget, file, { allowShrink, preserve: checkedSince !== undefined }));
    const outcome: FileOutcome = Result.isSuccess(synced) ? synced.success : { stored: false, failure: { source: file.url, error: synced.failure.message } };
    if (outcome.stored) stored += 1;
    if (outcome.failure) failures.push(outcome.failure);
  }
  console.log(`wch-results: ${listed.length} files listed, ${due.length} due, ${stored} stored, ${notReached} not reached, ${failures.length - notReached} problem(s)`);
  const outcome: SyncOutcome = { files: due.length, stored, failures, notReached };
  return outcome;
});

type RunAnswer = { files: number; stored: number };

const syncResults = Effect.fnUntraced(function* (ctx: ActionCtx, options: SyncOptions) {
  const { files, stored, failures } = yield* syncFiles(ctx, options);
  if (failures.length) return yield* Effect.fail(sourcesFailed(`wch-results: ${failures.length} problem(s), ${stored} of ${files} file(s) stored`, failures));
  const answer: RunAnswer = { files, stored };
  return answer;
});

export const run = internalAction({
  args: { sources: v.optional(v.array(wchSource)), only: v.optional(v.array(v.string())), allowShrink: v.optional(v.boolean()) },
  handler: async (ctx, { sources = WCH_SOURCES, only, allowShrink }): Promise<RunAnswer> => await runScraper(syncResults(ctx, { sources, only, allowShrink: allowShrink ?? false })),
});

const backfillArgs = {
  sources: v.optional(v.array(wchSource)),
  startedAt: v.optional(v.number()),
  link: v.optional(v.number()),
  stored: v.optional(v.number()),
  problems: v.optional(v.number()),
};

const backfillSource = Effect.fnUntraced(function* (ctx: ActionCtx, args: ObjectType<typeof backfillArgs>) {
  const [source, ...later] = args.sources ?? WCH_SOURCES;
  if (source === undefined) return;
  const link = args.link ?? 1;
  const startedAt = args.startedAt ?? Date.now();
  const { stored, failures, notReached } = yield* syncFiles(ctx, { sources: [source], allowShrink: false, checkedSince: startedAt });
  const problems = (args.problems ?? 0) + failures.length - notReached;
  for (const failure of failures.filter((f) => !f.notReached)) console.error(`wch-results backfill: ${failure.source}: ${failure.error}`);
  const total = (args.stored ?? 0) + stored;
  const remaining = notReached > 0 ? [source, ...later] : later;
  if (remaining.length > 0 && link < MAX_BACKFILL_LINKS) {
    yield* storing(() => ctx.scheduler.runAfter(BACKFILL_DELAY_MS, internal.scrapers.wchResults.backfill, { sources: remaining, startedAt, link: link + 1, stored: total, problems }));
    return;
  }
  console.log(`wch-results backfill done after ${link} link(s): ${total} files stored, ${problems} problem(s), ${notReached} file(s) of ${source} still not reached`);
});

export const backfill = internalAction({
  args: backfillArgs,
  handler: async (ctx, args): Promise<void> => await runScraper(backfillSource(ctx, args)),
});
