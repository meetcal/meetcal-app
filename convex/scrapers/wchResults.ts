'use node';

import { v } from 'convex/values';
import { internalAction, type ActionCtx } from '../_generated/server';
import { internal } from '../_generated/api';
import { errorMessage } from '../lib/errors';
import { sourcesFailed, type SourceFailure } from '../lib/cronAlerts';
import { NOT_REACHED, runBudget, type RunBudget } from './lib/budget';
import { fetchText } from './lib/http';
import { downloadWchFile, workbookHash } from './lib/wchDownload';
import { pdfRunLines } from './lib/pdf';
import { readLegacyWorkbook } from './lib/wchLegacyWorkbook';
import { readWorkbook } from './lib/xlsxRead';
import { readWchBook, readWchWorkbook, type ParsedFile } from './parse/wchBooks';
import { isDue, matchSample, matchWindow, meetIdentity, meetTitle, storedResults, type FileFormat, type LedgerEntry } from './parse/wchResults';
import { listFiles, type ResultFile, type WchSource } from './wchListings';
import { WCH_SOURCES } from '../lib/wch';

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

async function parsedFiles(budget: RunBudget, file: ResultFile, format: FileFormat, bytes: Uint8Array, contentHash: string): Promise<ParsedFile[]> {
  if (format === 'pdf') {
    const pages = await budget.orStop(pdfRunLines(bytes.slice(), { asDisplayed: true, includeY: true }), READ_DEADLINE_SHARE);
    return readWchBook(file, contentHash, pages);
  }
  const sheets = format === 'xls' ? readLegacyWorkbook(bytes) : readWorkbook(bytes);
  return readWchWorkbook(file, workbookHash(file.url, sheets, contentHash), sheets);
}

type WritePolicy = { allowShrink: boolean; preserve: boolean };

async function settle(ctx: ActionCtx, file: Settled, policy: WritePolicy): Promise<{ deleted: number; status: Settled['status'] }> {
  return await ctx.runMutation(internal.ingest.settleWchResultFile, { file, ...policy });
}

const emptyFile = (file: ResultFile) => ({ url: file.url, source: file.source, eventId: null, meet: null, date: file.date, contentHash: null, results: [] });

async function syncFile(ctx: ActionCtx, budget: RunBudget, file: ResultFile, policy: WritePolicy, selected?: Set<string>): Promise<{ stored: boolean; failure?: SourceFailure }> {
  const failed = async (error: string) => {
    if (selected && !selected.has(file.url)) return { stored: false, failure: { source: file.url, error } };
    const { status } = await settle(ctx, { ...emptyFile(file), status: 'failed', error }, policy);
    return { stored: false, failure: { source: file.url, error: status === 'unreadable' ? `${error} (given up on after repeated failures)` : error } };
  };
  const unavailable = async (error: string) => {
    if (selected && !selected.has(file.url)) return { stored: false, failure: { source: file.url, error } };
    await settle(ctx, { ...emptyFile(file), status: 'unreadable', error }, policy);
    return { stored: false };
  };
  if (/\b(?:IWF\b.*(?:world|mondia)|world masters championships|pan[ -]?american (?:masters )?championships)/i.test(file.title) || new URL(file.url).hostname === 'iwf.sport') {
    return await unavailable('international results book without a separate Canadian field');
  }
  let document: Awaited<ReturnType<typeof downloadWchFile>>;
  try {
    document = await budget.orStop(downloadWchFile(file.url), READ_DEADLINE_SHARE);
  } catch (error) {
    return await failed(`not downloaded: ${errorMessage(error)}`);
  }
  if ('unavailable' in document) return await unavailable(document.unavailable);
  const { bytes, format, contentHash } = document;
  if (file.expectedHash && (format !== file.format || contentHash !== file.expectedHash)) return { stored: false, failure: { source: file.url, error: 'archived Canadian result document has changed' } };
  let parts: ParsedFile[];
  try {
    parts = await parsedFiles(budget, file, format, bytes, contentHash);
  } catch (error) {
    return await failed(`not read as ${format}: ${errorMessage(error)}`);
  }
  if (selected) {
    for (const url of selected) {
      if (!parts.some((part) => part.file.url === url)) return { stored: false, failure: { source: url, error: 'requested part not found in this edition' } };
    }
    if (!selected.has(file.url) || policy.allowShrink) parts = parts.filter((part) => selected.has(part.file.url));
  }
  let stored = false;
  for (const part of parts.reverse()) {
    const outcome = await syncPart(ctx, budget, part, policy);
    if (outcome.failure) return outcome;
    stored ||= outcome.stored;
  }
  return { stored };
}

async function syncPart(ctx: ActionCtx, budget: RunBudget, { file, contentHash, parsed }: ParsedFile, policy: WritePolicy): Promise<{ stored: boolean; failure?: SourceFailure }> {
  const draft = storedResults(parsed.results, { eventId: '', meet: '', date: '' });
  if (draft.length === 0) {
    await settle(ctx, { ...emptyFile(file), contentHash, status: 'empty' }, policy);
    return { stored: false };
  }
  const identity = meetIdentity(file, parsed, contentHash);
  const context = await ctx.runQuery(internal.ingest.wchFileContext, {
    preserve: policy.preserve,
    url: file.url,
    source: file.source,
    contentHash,
    identity: identity === null ? null : { eventId: identity.eventId, meet: identity.title, date: identity.date },
    results: draft.map((row) => ({ name: row.name, age: row.age })),
    sample: matchSample(draft),
    window: matchWindow(identity, meetTitle(file.title)),
  });
  if (context.refusal !== null && !policy.allowShrink) return { stored: false, failure: { source: file.url, error: context.refusal } };
  if (context.mirrorOf !== null) {
    await settle(ctx, { ...emptyFile(file), contentHash, status: 'mirror', error: `same file as ${context.mirrorOf}` }, policy);
    return { stored: false };
  }
  const event = context.event;
  if (event === null) {
    const error = 'neither the file nor its listing dates the meet, and no stored meet holds its lifters';
    await settle(ctx, { ...emptyFile(file), contentHash, status: 'unreadable', error }, policy);
    return { stored: false };
  }
  const { eventId, meet, date } = event;
  const snatchRanks = draft.map((row) => row.snatchRank ?? null);
  const rows = draft.map(({ snatchRank: _rank, ...row }) => ({ ...row, eventId, meet, date }));
  budget.writeOnlyBeforeTheHardStop();
  const results = rows.map((row) => ({ name: row.name, age: row.age }));
  const entry = { url: file.url, source: file.source, status: 'stored' as const, eventId, meet, date, contentHash, results };
  const batch = { file: entry, rows, snatchRanks, ...policy };
  try {
    await ctx.runMutation(internal.ingest.settleWchResultFile, batch);
  } catch (error) {
    if (!MUTATION_TIMEOUT.test(errorMessage(error))) throw error;
    budget.writeOnlyBeforeTheHardStop();
    await ctx.runMutation(internal.ingest.settleWchResultFile, batch);
  }
  return { stored: true };
}

const newestFirst = (a: ResultFile, b: ResultFile) => (b.date ?? '').localeCompare(a.date ?? '');

type SyncOptions = { sources: readonly WchSource[]; only?: readonly string[]; allowShrink: boolean; checkedSince?: number };

function requestedFiles(listed: ResultFile[], only: readonly string[] | undefined, failures: SourceFailure[]): Map<string, Set<string>> | undefined {
  if (!only) return undefined;
  const urls = new Set(listed.map((file) => file.url));
  const requested = new Map<string, Set<string>>();
  for (const url of only) {
    const parent = urls.has(url) ? url : url.replace(/#(?:sheet|page)=[1-9]\d*$/, '');
    if (!urls.has(parent)) {
      failures.push({ source: url, error: 'asked for, but no listing read links it' });
      continue;
    }
    const parts = requested.get(parent) ?? new Set<string>();
    parts.add(url);
    requested.set(parent, parts);
  }
  return requested;
}

async function syncFiles(ctx: ActionCtx, { sources, only, allowShrink, checkedSince }: SyncOptions): Promise<SyncOutcome> {
  const budget = runBudget();
  const failures: SourceFailure[] = [];
  const listed = await listedFiles(budget, sources, failures);
  const requested = requestedFiles(listed, only, failures);
  const ledger = requested ? null : await ledgerOf(ctx, listed.map((file) => file.url));
  const now = Date.now();
  const due = listed.filter((file) => (requested ? requested.has(file.url) : isDue(ledger?.get(file.url), now, checkedSince))).sort(newestFirst);
  let stored = 0;
  let notReached = 0;
  for (const file of due) {
    const selected = requested?.get(file.url);
    if (budget.spent(READ_SHARE)) {
      for (const source of selected ?? [file.url]) {
        failures.push({ source, error: NOT_REACHED, notReached: true });
        notReached += 1;
      }
      continue;
    }
    try {
      const outcome = await syncFile(ctx, budget, file, { allowShrink, preserve: checkedSince !== undefined }, selected);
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
