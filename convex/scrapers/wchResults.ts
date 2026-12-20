'use node';

import { createHash } from 'node:crypto';
import { v } from 'convex/values';
import { internalAction, type ActionCtx } from '../_generated/server';
import { internal } from '../_generated/api';
import { errorMessage } from '../lib/errors';
import { sourcesFailed, type SourceFailure } from '../lib/cronAlerts';
import { NOT_REACHED, runBudget, type RunBudget } from './lib/budget';
import { fetchBytes, fetchText } from './lib/http';
import { pdfCreationDay, pdfRunLines } from './lib/pdf';
import { readWorkbook, workbookCreatedDay } from './lib/xlsxRead';
import { owlcmsPdfResults, owlcmsXlsxResults, type OwlcmsResults } from './parse/owlcms';
import { fileFormat, isDue, matchSample, matchWindow, meetIdentity, meetTitle, storedResults, type FileFormat, type LedgerEntry } from './parse/wchResults';
import { listFiles, WCH_SOURCES, type ResultFile, type WchSource } from './wchListings';

const READ_SHARE = 0.6;
const READ_DEADLINE_SHARE = 0.8;
const FILE_TIMEOUT_MS = 60_000;
const INGEST_BATCH = 200;
const LEDGER_BATCH = 400;
const MAX_BACKFILL_LINKS = 60;
const BACKFILL_DELAY_MS = 5_000;

const wchSource = v.union(
  v.literal('bc'),
  v.literal('ab'),
  v.literal('sk'),
  v.literal('mb'),
  v.literal('on'),
  v.literal('qc'),
  v.literal('ns'),
  v.literal('masters'),
);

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

type SyncOutcome = { files: number; stored: number; failures: SourceFailure[]; notReached: number };

async function listedFiles(budget: RunBudget, sources: readonly WchSource[], failures: SourceFailure[]): Promise<ResultFile[]> {
  const byUrl = new Map<string, ResultFile>();
  for (const source of sources) {
    try {
      for (const file of await budget.orStop(listFiles(source, (url) => fetchText(url)), READ_DEADLINE_SHARE)) if (!byUrl.has(file.url)) byUrl.set(file.url, file);
    } catch (error) {
      failures.push({ source: `listing ${source}`, error: errorMessage(error) });
    }
  }
  return [...byUrl.values()];
}

async function ledgerOf(ctx: ActionCtx, urls: readonly string[]): Promise<Map<string, LedgerEntry>> {
  const ledger = new Map<string, LedgerEntry>();
  for (let i = 0; i < urls.length; i += LEDGER_BATCH) {
    const entries = await ctx.runQuery(internal.ingest.wchResultFiles, { urls: urls.slice(i, i + LEDGER_BATCH) });
    for (const { url, ...entry } of entries) ledger.set(url, entry);
  }
  return ledger;
}

async function parsedFile(budget: RunBudget, format: FileFormat, bytes: Uint8Array): Promise<OwlcmsResults> {
  if (format === 'xlsx') return owlcmsXlsxResults(readWorkbook(bytes));
  return owlcmsPdfResults(await budget.orStop(pdfRunLines(bytes.slice()), READ_DEADLINE_SHARE));
}

async function createdDay(format: FileFormat, bytes: Uint8Array): Promise<string | null> {
  try {
    return format === 'xlsx' ? workbookCreatedDay(bytes) : await pdfCreationDay(bytes.slice());
  } catch {
    return null;
  }
}

async function settle(ctx: ActionCtx, file: Settled, allowShrink: boolean): Promise<{ deleted: number; status: Settled['status'] }> {
  return await ctx.runMutation(internal.ingest.settleWchResultFile, { file, allowShrink });
}

const emptyFile = (file: ResultFile) => ({ url: file.url, source: file.source, eventId: null, meet: null, date: file.date, contentHash: null, results: [] });

async function syncFile(ctx: ActionCtx, budget: RunBudget, file: ResultFile, firstSight: boolean, allowShrink: boolean): Promise<{ stored: boolean; failure?: SourceFailure }> {
  const failed = async (error: string) => {
    const { status } = await settle(ctx, { ...emptyFile(file), status: 'failed', error }, allowShrink);
    return { stored: false, failure: { source: file.url, error: status === 'unreadable' ? `${error} (given up on after repeated failures)` : error } };
  };
  let bytes: Uint8Array;
  try {
    bytes = await budget.orStop(fetchBytes(file.url, FILE_TIMEOUT_MS), READ_DEADLINE_SHARE);
  } catch (error) {
    return await failed(`not downloaded: ${errorMessage(error)}`);
  }
  const format = fileFormat(bytes);
  if (format === null) return await failed(`not a PDF or workbook (${bytes.length} bytes)`);
  let parsed: OwlcmsResults;
  try {
    parsed = await parsedFile(budget, format, bytes);
  } catch (error) {
    return await failed(`not read as ${format}: ${errorMessage(error)}`);
  }
  const contentHash = createHash('sha256').update(bytes).digest('hex');
  if (parsed.results.length === 0) {
    await settle(ctx, { ...emptyFile(file), contentHash, status: 'empty' }, allowShrink);
    return { stored: false };
  }
  const exact = parsed.date ?? file.date;
  const identity = meetIdentity(file, parsed, exact === null ? await createdDay(format, bytes) : null);
  const draft = storedResults(parsed.results, { eventId: '', meet: '', date: '' });
  const context = await ctx.runQuery(internal.ingest.wchFileContext, {
    url: file.url,
    source: file.source,
    contentHash,
    identity: identity === null ? null : { eventId: identity.eventId, meet: identity.title, date: identity.date },
    results: draft.map((row) => ({ name: row.name, age: row.age })),
    sample: matchSample(draft),
    window: matchWindow(identity, meetTitle(file.title)),
  });
  if (context.refusal !== null && !allowShrink) return { stored: false, failure: { source: file.url, error: context.refusal } };
  if (context.mirrorOf !== null) {
    await settle(ctx, { ...emptyFile(file), contentHash, status: 'mirror', error: `same file as ${context.mirrorOf}` }, allowShrink);
    return { stored: false };
  }
  const event = context.event;
  if (event === null) {
    const error = 'neither the file nor its listing dates the meet, and no stored meet holds its lifters';
    await settle(ctx, { ...emptyFile(file), contentHash, status: 'unreadable', error }, allowShrink);
    return firstSight ? { stored: false, failure: { source: file.url, error } } : { stored: false };
  }
  const { eventId, meet, date } = event;
  const rows = draft.map((row) => ({ ...row, eventId, meet, date }));
  for (let i = 0; i < rows.length; i += INGEST_BATCH) {
    budget.writeOnlyBeforeTheHardStop();
    await ctx.runMutation(internal.ingest.upsertLiftingResults, { rows: rows.slice(i, i + INGEST_BATCH), allowShrink });
  }
  const results = rows.map((row) => ({ name: row.name, age: row.age }));
  await settle(ctx, { url: file.url, source: file.source, status: 'stored', eventId, meet, date, contentHash, results }, allowShrink);
  return { stored: true };
}

const newestFirst = (a: ResultFile, b: ResultFile) => (b.date ?? '').localeCompare(a.date ?? '');

type SyncOptions = { sources: readonly WchSource[]; only?: readonly string[]; allowShrink: boolean; checkedSince?: number };

async function syncFiles(ctx: ActionCtx, { sources, only, allowShrink, checkedSince }: SyncOptions): Promise<SyncOutcome> {
  const budget = runBudget();
  const failures: SourceFailure[] = [];
  const listed = await listedFiles(budget, sources, failures);
  const ledger = await ledgerOf(
    ctx,
    listed.map((file) => file.url),
  );
  const now = Date.now();
  const due = listed.filter((file) => (only === undefined ? isDue(ledger.get(file.url), now, checkedSince) : only.includes(file.url))).sort(newestFirst);
  for (const url of only ?? []) {
    if (!listed.some((file) => file.url === url)) failures.push({ source: url, error: 'asked for, but no listing read links it' });
  }
  let stored = 0;
  let notReached = 0;
  for (const file of due) {
    if (budget.spent(READ_SHARE)) {
      failures.push({ source: file.url, error: NOT_REACHED, notReached: true });
      notReached += 1;
      continue;
    }
    try {
      const outcome = await syncFile(ctx, budget, file, !ledger.has(file.url), allowShrink);
      if (outcome.stored) stored += 1;
      if (outcome.failure) failures.push(outcome.failure);
    } catch (error) {
      failures.push({ source: file.url, error: errorMessage(error) });
    }
  }
  console.log(`wch-results: ${listed.length} files listed, ${due.length} due, ${stored} stored, ${notReached} not reached, ${failures.length - notReached} problem(s)`);
  return { files: due.length, stored, failures, notReached };
}

export const run = internalAction({
  args: { sources: v.optional(v.array(wchSource)), only: v.optional(v.array(v.string())), allowShrink: v.optional(v.boolean()) },
  handler: async (ctx, { sources = WCH_SOURCES, only, allowShrink }): Promise<{ files: number; stored: number }> => {
    const { files, stored, failures } = await syncFiles(ctx, { sources, only, allowShrink: allowShrink ?? false });
    if (failures.length) throw sourcesFailed(`wch-results: ${failures.length} problem(s), ${stored} of ${files} file(s) stored`, failures);
    return { files, stored };
  },
});

export const backfill = internalAction({
  args: {
    sources: v.optional(v.array(wchSource)),
    startedAt: v.optional(v.number()),
    link: v.optional(v.number()),
    stored: v.optional(v.number()),
    problems: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<void> => {
    const [source, ...later] = args.sources ?? WCH_SOURCES;
    if (source === undefined) return;
    const link = args.link ?? 1;
    const startedAt = args.startedAt ?? Date.now();
    const { stored, failures, notReached } = await syncFiles(ctx, { sources: [source], allowShrink: false, checkedSince: startedAt });
    const problems = (args.problems ?? 0) + failures.length - notReached;
    for (const failure of failures.filter((f) => !f.notReached)) console.error(`wch-results backfill: ${failure.source}: ${failure.error}`);
    const total = (args.stored ?? 0) + stored;
    const remaining = notReached > 0 ? [source, ...later] : later;
    if (remaining.length > 0 && link < MAX_BACKFILL_LINKS) {
      await ctx.scheduler.runAfter(BACKFILL_DELAY_MS, internal.scrapers.wchResults.backfill, { sources: remaining, startedAt, link: link + 1, stored: total, problems });
      return;
    }
    console.log(`wch-results backfill done after ${link} link(s): ${total} files stored, ${problems} problem(s), ${notReached} file(s) of ${source} still not reached`);
  },
});

const RESET_LINK_MS = 4 * 60 * 1000;

export const reset = internalAction({
  args: { files: v.optional(v.number()), results: v.optional(v.number()) },
  handler: async (ctx, args): Promise<void> => {
    const startedAt = Date.now();
    let files = args.files ?? 0;
    let results = args.results ?? 0;
    for (let urls = await ctx.runQuery(internal.ingest.wchResultFileUrls, {}); urls.length > 0; urls = await ctx.runQuery(internal.ingest.wchResultFileUrls, {})) {
      for (const url of urls) {
        results += (await ctx.runMutation(internal.ingest.forgetWchResultFile, { url })).deleted;
        files += 1;
      }
      if (Date.now() - startedAt > RESET_LINK_MS) {
        await ctx.scheduler.runAfter(0, internal.scrapers.wchResults.reset, { files, results });
        return;
      }
    }
    for (let deleted = -1; deleted !== 0; ) {
      deleted = (await ctx.runMutation(internal.ingest.deleteUnlistedWchResults, {})).deleted;
      results += deleted;
      if (deleted !== 0 && Date.now() - startedAt > RESET_LINK_MS) {
        await ctx.scheduler.runAfter(0, internal.scrapers.wchResults.reset, { files, results });
        return;
      }
    }
    console.log(`wch-results reset: ${files} file(s) forgotten, ${results} result(s) deleted`);
  },
});
