import * as Effect from 'effect/Effect';

import type { TableNames } from '../../convex/_generated/dataModel';
import { DAY_MS, isoDateOf } from '../../convex/lib/dates';
import { errorMessage } from '../../convex/lib/errors';
import { WATCHED_PAGES } from '../../convex/scrapers/parse/watchedPages';
import { attempt, attemptAsync, ScriptError } from '../effects/script-error';
import { brokenLinkCheck, brokenPdfChecks, emptiedStartListChecks, failureChecks, fallbackChecks, missingFileChecks, refusedRequestChecks, rowChecks, unavailableChecks, unreadChecks, type VerifiedRows } from './checks';
import { documentReport, documentsOf, noLongerRead, pairedWithOld, type SourceDocument } from './documents';
import { cronRunOf, VERIFIED_JOBS, type Federation, type VerifiedTable } from './jobs';
import { memoryConvex, type StoredRow, type TableRows } from './memory-convex';
import { replayTransport, sourceRequests, withSourceNetwork, type Exchange, type Transport } from './network';
import { recordChanges } from './record-diff';
import { verdictOf, type Check, type DocumentReport, type JobReport, type RecordChange } from './report';

const RECENT_CHANGE_DAYS = 7;
const LINK_CHECKS_AT_ONCE = 6;
const LINK_TIMEOUT_MS = 30_000;
const SETTINGS_THAT_SEND_EMAIL: ReadonlySet<string> = new Set(['URLWATCH_EMAIL', 'ALERT_EMAIL']);
const DATED_TABLES: ReadonlySet<TableNames> = new Set(['meets']);

const verifiedJob = (job: string) => {
  const found = VERIFIED_JOBS[job];
  if (!found) throw new Error(`no verified job ${job}`);
  return found;
};

const writtenTables = (job: string) => Object.keys(verifiedJob(job).writes) as VerifiedTable[];

export function tablesFor(jobs: readonly string[]): TableNames[] {
  const tables = jobs.flatMap((job) => [...writtenTables(job), ...(verifiedJob(job).reads ?? [])]);
  return [...new Set<TableNames>([...tables, ...(tables.some((table) => DATED_TABLES.has(table)) ? (['meet_result_titles'] as const) : [])])];
}

export type JobRun = { rows: VerifiedRows; exchanges: Exchange[]; refused: string[]; result: unknown; failure: { error: unknown } | null };

type RunOptions = { seed: TableRows; transport: Transport; only?: readonly string[] | null; allowShrink?: boolean };

const withoutEmails = <A, E>(work: Effect.Effect<A, E>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const saved = Object.fromEntries(Object.entries(process.env).filter(([key]) => SETTINGS_THAT_SEND_EMAIL.has(key)));
      for (const key of SETTINGS_THAT_SEND_EMAIL) delete process.env[key];
      return saved;
    }),
    () => work,
    (saved) => Effect.sync(() => {
      for (const key of SETTINGS_THAT_SEND_EMAIL) delete process.env[key];
      Object.assign(process.env, saved);
    }),
  );

export const runJob = Effect.fnUntraced(function* (job: string, { seed, transport, only = null, allowShrink = false }: RunOptions) {
  const run = yield* attempt(() => cronRunOf(job, only));
  const tables = yield* attempt(() => tablesFor([job]));
  const needed = Object.fromEntries(tables.map((table) => [table, seed[table] ?? []]));
  const convex = yield* memoryConvex(needed, allowShrink ? { allowShrink } : {});
  const { writes } = verifiedJob(job);
  const scopedRows = Effect.gen(function* () {
    const scoped = new Map<VerifiedTable, StoredRow[]>();
    for (const [table, isOurs] of Object.entries(writes) as [VerifiedTable, (row: StoredRow) => boolean][]) {
      const rows = yield* convex.rows(table);
      scoped.set(table, rows.filter(isOurs));
    }
    return scoped;
  });
  const before = yield* scopedRows;
  const { exchanges, refused, outcome } = yield* withSourceNetwork(transport, ({ exchanges, refused }) =>
    withoutEmails(attemptAsync(() => run(convex.runAction))).pipe(
      Effect.result,
      Effect.map((outcome) => ({ exchanges, refused, outcome })),
    ),
  );
  const after = yield* scopedRows;
  const rows: VerifiedRows = {};
  for (const table of writtenTables(job)) rows[table] = { before: before.get(table) ?? [], after: after.get(table) ?? [] };
  const result = outcome._tag === 'Success' ? outcome.success : undefined;
  const failure = outcome._tag === 'Failure' ? { error: outcome.failure.cause } : null;
  return { rows, exchanges, refused, result, failure } satisfies JobRun;
});

const textOf = (row: StoredRow | undefined, field: string) => (typeof row?.[field] === 'string' ? row[field] : '');

function watchedPageReports({ before, after }: { before: StoredRow[]; after: StoredRow[] }, federations: readonly Federation[], now: number): { documents: DocumentReport[]; checks: Check[] } {
  const documents: DocumentReport[] = [];
  const checks: Check[] = [];
  for (const { name, url, federation } of WATCHED_PAGES) {
    if (federations.length && !federations.includes(federation)) continue;
    const stored = before.find((row) => row.url === url);
    const read = after.find((row) => row.url === url);
    const failure = textOf(read, 'error');
    if (failure) {
      checks.push(...failureChecks(new Error(`${name}: ${failure}`)));
      continue;
    }
    const document = (text: string): SourceDocument => ({ key: url, url, title: name, lines: text.split('\n') });
    const [storedText, liveText, previousText] = [textOf(stored, 'text'), textOf(read, 'text'), textOf(stored, 'previousText')];
    const changedAt = Number(stored?.changedAt ?? 0);
    const alreadyAlerted = storedText === liveText && previousText !== '' && changedAt > now - RECENT_CHANGE_DAYS * DAY_MS;
    if (alreadyAlerted) documents.push(documentReport(document(liveText), document(previousText), `Before the change on ${isoDateOf(changedAt)}`));
    else documents.push(documentReport(document(liveText), storedText ? document(storedText) : null, 'Stored in Convex'));
  }
  return { documents, checks };
}

const PDF_LINK = /^PDF: (.+)$/gm;

function watchedPdfLinks(pages: readonly StoredRow[], federations: readonly Federation[]): { links: string[]; checks: Check[] } {
  const found = WATCHED_PAGES.filter((page) => federations.length === 0 || federations.includes(page.federation)).flatMap(({ url }) => {
    const page = pages.find((row) => row.url === url);
    return page?.error ? [] : [...textOf(page, 'text').matchAll(PDF_LINK)].map(([, href = '']) => ({ href, page: url, address: URL.parse(href, url)?.toString() ?? null }));
  });
  const links = found.flatMap(({ address }) => (address === null ? [] : [address]));
  return { links: [...new Set(links)], checks: found.filter(({ address }) => address === null).map(({ href, page }) => brokenLinkCheck(href, page)) };
}

export const linkChecks = Effect.fnUntraced(function* (urls: readonly string[], transport: Transport, timeoutMs = LINK_TIMEOUT_MS) {
  const { exchanges, refused, send } = sourceRequests((request) => transport(request).pipe(
    Effect.timeout(timeoutMs),
    Effect.catchTag('TimeoutError', (cause) => Effect.fail(new ScriptError({ message: cause.message, cause }))),
  ));
  yield* Effect.forEach(
    urls,
    (url) => Effect.result(send({ method: 'GET', url, body: null, headers: {} })),
    { concurrency: LINK_CHECKS_AT_ONCE, discard: true },
  );
  return [...refusedRequestChecks(refused), ...brokenPdfChecks(exchanges)];
});

const wasRefused = (checks: readonly Check[]) => checks.some((check) => check.kind === 'write-refused');

const rowsWithoutRefusal = Effect.fnUntraced(function* (job: string, first: JobRun, options: RunOptions) {
  const again = yield* runJob(job, { ...options, transport: replayTransport(first.exchanges), allowShrink: true });
  const stillFails = again.failure !== null && /ArgumentValidationError|Validator error/.test(errorMessage(again.failure.error));
  return stillFails ? null : again.rows;
});

export type Baseline = { label: string; documents: readonly SourceDocument[] };

export type VerifyOptions = {
  seed: TableRows;
  transport: Transport;
  federations: readonly Federation[];
  only?: readonly string[] | null;
  baseline: Baseline | null;
  now?: number;
};

export type VerifiedJobRun = { report: JobReport; documents: SourceDocument[] };

export function jobNotVerified(job: string, error: unknown): JobReport {
  const { label, federations } = verifiedJob(job);
  const checks = failureChecks(error).map((check): Check => ({ ...check, severity: 'error' }));
  return { job, label, federations: [...federations], verdict: 'problems', durationMs: 0, checks, tables: [], showsRefusedChanges: false, changes: [], documents: [] };
}

export const reportedWhenBroken = (job: string, verified: Effect.Effect<VerifiedJobRun, ScriptError>) =>
  verified.pipe(
    Effect.catchDefect((cause) => Effect.fail(new ScriptError({ message: errorMessage(cause), cause }))),
    Effect.catch((failure) => Effect.succeed({ report: jobNotVerified(job, failure.cause ?? failure), documents: null })),
  );

export const verifyJob = Effect.fnUntraced(function* (job: string, { seed, transport, federations, only = null, baseline, now = Date.now() }: VerifyOptions) {
  const started = performance.now();
  const { label, federations: jobFederations } = yield* attempt(() => verifiedJob(job));
  const run = yield* runJob(job, { seed, transport, only });
  const { rows, exchanges, refused, result, failure } = run;
  const readChecks = failure ? failureChecks(failure.error) : [...(rows.watched_pages ? [] : unavailableChecks(exchanges)), ...unreadChecks(result, exchanges, only)];
  const checks = [...readChecks, ...emptiedStartListChecks(result, rows.athletes?.before ?? []), ...missingFileChecks(job, result, rows.qualifying_totals?.before ?? []), ...refusedRequestChecks(refused), ...fallbackChecks(job, exchanges)];
  const allowedRows = wasRefused(checks) ? yield* rowsWithoutRefusal(job, run, { seed, transport, only }) : null;
  const comparedRows = allowedRows ?? rows;
  const changes: RecordChange[] = [];
  const documents: SourceDocument[] = [];
  const documentReports: DocumentReport[] = [];
  if (rows.watched_pages) {
    const pages = watchedPageReports(rows.watched_pages, federations, now);
    const pdfs = watchedPdfLinks(rows.watched_pages.after, federations);
    checks.push(...pages.checks, ...pdfs.checks, ...(yield* linkChecks(pdfs.links, transport)));
    documentReports.push(...pages.documents);
  } else {
    checks.push(...rowChecks(rows, now), ...brokenPdfChecks(exchanges));
    for (const table of writtenTables(job)) changes.push(...recordChanges(table, comparedRows[table]?.before ?? [], comparedRows[table]?.after ?? []));
    documents.push(...(yield* documentsOf(exchanges)));
    documentReports.push(...pairedWithOld(documents, baseline?.documents ?? []).map((pair) => documentReport(pair.now, pair.before, baseline?.label ?? null)));
    if (only === null && readChecks.length === 0) {
      documentReports.push(...noLongerRead(documents, baseline?.documents ?? []).map((gone) => documentReport({ ...gone, title: `${gone.title} (no longer read)`, lines: [] }, gone, baseline?.label ?? null)));
    }
  }
  const countOf = (table: string, kind: 'add' | 'update' | 'remove') => changes.filter((change) => change.table === table && change.kind === kind).length;
  const tables = rows.watched_pages
    ? []
    : writtenTables(job).map((table) => ({
        table,
        before: comparedRows[table]?.before.length ?? 0,
        after: comparedRows[table]?.after.length ?? 0,
        added: countOf(table, 'add'),
        updated: countOf(table, 'update'),
        removed: countOf(table, 'remove'),
      }));
  return {
    documents,
    report: {
      job,
      label,
      federations: [...jobFederations],
      verdict: verdictOf(checks, changes, documentReports),
      durationMs: Math.round(performance.now() - started),
      checks,
      tables,
      showsRefusedChanges: allowedRows !== null,
      changes,
      documents: documentReports,
    },
  } satisfies VerifiedJobRun;
});
