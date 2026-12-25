import { describeFailure } from '../../convex/lib/cronAlerts';
import { DAY_MS, isoDateOf } from '../../convex/lib/dates';
import { isRecord } from '../../convex/lib/json';
import { exceedsShrink } from '../../convex/lib/shrinkGuard';
import { canonicalMeetDate, isMeetTimeZone } from '../../convex/lib/validation';
import type { Row, VerifiedTable } from './jobs';
import type { StoredRow } from './memory-convex';
import { requestKey, type Exchange } from './network';
import { rowLabel } from './record-diff';
import type { Check } from './report';

const LONGEST_MEET_DAYS = 45;
const FURTHEST_MEET_YEARS = 3;
const DROP_WORTH_A_LOOK = { share: 0.1, min: 5 };
const PDF_HEADER_WINDOW = 1024;
const NAMED_ROWS = 5;

export type Verified = { before: StoredRow[]; after: StoredRow[] };
export type VerifiedRows = Partial<Record<VerifiedTable, Verified>>;

const error = (kind: Check['kind'], message: string): Check => ({ severity: 'error', kind, message });
const warning = (kind: Check['kind'], message: string): Check => ({ severity: 'warning', kind, message });

const REFUSED_WRITE = /\brefus(?:ed|es|ing) to\b/i;
const UNREACHABLE = /failed (?:after \d+ attempt\(s\): GET \S+ failed )?with (?:403|429|4[67]\d|5\d\d)|timeout|timed out|fetch failed|unable to connect|ECONN|ETIMEDOUT|socket|bot challenge|not reached:/i;

function failureCheck(message: string): Check {
  if (REFUSED_WRITE.test(message)) return error('write-refused', message);
  return UNREACHABLE.test(message) ? warning('source-unreachable', message) : error('source-failed', message);
}

export function failureChecks(failure: unknown): Check[] {
  const { error: message, failures } = describeFailure(failure);
  return failures ? failures.map((each) => failureCheck(`${each.source}: ${each.error}`)) : [failureCheck(message)];
}

function dateProblem({ startDate, endDate }: Row, now: number): string | null {
  const [start, end] = [startDate, endDate].map(String);
  if (start === undefined || end === undefined || canonicalMeetDate(start) !== start || canonicalMeetDate(end) !== end) return `dates ${start} to ${end} are not calendar dates`;
  if (end < start) return `ends ${end}, before it starts ${start}`;
  if (Date.parse(end) - Date.parse(start) > LONGEST_MEET_DAYS * DAY_MS) return `runs ${start} to ${end}, over ${LONGEST_MEET_DAYS} days`;
  if (start > isoDateOf(now + FURTHEST_MEET_YEARS * 366 * DAY_MS)) return `starts ${start}, over ${FURTHEST_MEET_YEARS} years away`;
  return null;
}

const UNKNOWN_PLACES: ReadonlySet<unknown> = new Set(['', 'TBD', 'Unknown', undefined]);

function meetChecks(rows: readonly StoredRow[], changed: readonly StoredRow[], now: number): Check[] {
  return rows
    .filter((row) => row.status !== 'completed')
    .flatMap((row) => {
      const name = rowLabel('meets', row);
      const problem = dateProblem(row, now);
      const unsound = (kind: Check['kind'], message: string) => (changed.includes(row) ? error(kind, message) : warning(kind, `${message}. Convex already stores it like this`));
      return [
        ...(problem === null ? [] : [unsound('invalid-date', `${name} ${problem}`)]),
        ...(isMeetTimeZone(String(row.timeZone ?? '')) ? [] : [unsound('missing-time-zone', `${name} has no time zone (${String(row.venueCity)}, ${String(row.venueState)})`)]),
        ...(UNKNOWN_PLACES.has(row.venueCity) || UNKNOWN_PLACES.has(row.venueState) ? [warning('missing-venue', `${name} has no city or state`)] : []),
      ];
    });
}

const positive = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0;
const absentOrZeroOrMore = (value: unknown) => value === undefined || value === 0 || positive(value);

const liftsAreSound = ({ snatchRecord, cjRecord, totalRecord }: Row) => [snatchRecord, cjRecord, totalRecord].every(absentOrZeroOrMore);

const TOTALS_ARE_SOUND: Partial<Record<VerifiedTable, (row: Row) => boolean>> = {
  standards: ({ standardA, standardB }) => positive(standardA) && absentOrZeroOrMore(standardB) && (standardB === undefined || Number(standardB) <= Number(standardA)),
  qualifying_totals: ({ qualifyingTotal, invitationTotal }) => positive(qualifyingTotal) && absentOrZeroOrMore(invitationTotal),
  records: liftsAreSound,
  wso_records: liftsAreSound,
  athletes: ({ weightClass, entryTotal }) => weightClass !== '' && typeof entryTotal === 'number' && entryTotal >= 0,
};

const named = (table: VerifiedTable, rows: readonly Row[]) =>
  `${rows.slice(0, NAMED_ROWS).map((row) => rowLabel(table, row)).join('; ')}${rows.length > NAMED_ROWS ? `; and ${rows.length - NAMED_ROWS} more` : ''}`;

function totalChecks(table: VerifiedTable, changed: readonly StoredRow[]): Check[] {
  const sound = TOTALS_ARE_SOUND[table];
  const unsound = sound ? changed.filter((row) => !sound(row)) : [];
  return unsound.length ? [error('invalid-total', `${unsound.length} ${table} row(s) hold a missing, negative or out-of-order total: ${named(table, unsound)}`)] : [];
}

function dropChecks(table: VerifiedTable, { before, after }: Verified): Check[] {
  const kept = new Set(after.map((row) => row._id));
  const removed = before.filter((row) => !kept.has(row._id));
  const message = `${removed.length} of ${before.length} stored ${table} rows would be removed: ${named(table, removed)}`;
  if (exceedsShrink(removed.length, before.length)) return [error('record-drop', message)];
  return exceedsShrink(removed.length, before.length, DROP_WORTH_A_LOOK) ? [warning('record-drop', message)] : [];
}

export function rowChecks(rows: VerifiedRows, now: number): Check[] {
  return (Object.entries(rows) as [VerifiedTable, Verified][]).flatMap(([table, verified]) => {
    const stored = new Map(verified.before.map((row) => [row._id, JSON.stringify(row)]));
    const changed = verified.after.filter((row) => stored.get(row._id) !== JSON.stringify(row));
    return [
      ...(verified.after.length === 0 && table !== 'sport80_entrants' ? [error('nothing-parsed', `no ${table} rows after the run`)] : []),
      ...(table === 'meets' ? meetChecks(verified.after, changed, now) : []),
      ...totalChecks(table, changed),
      ...dropChecks(table, verified),
    ];
  });
}

const isPdf = (body: Uint8Array) => Buffer.from(body.buffer, body.byteOffset, Math.min(body.length, PDF_HEADER_WINDOW)).includes('%PDF-');
const namesPdf = (url: string) => /\.pdf(?:[?#]|$)/i.test(url);

function pdfProblem({ url, response, error: failure }: Exchange): string | null {
  if (!response) return `${url}: ${failure ?? 'no answer'}`;
  if (response.status !== 200) return `${url} answered ${response.status}`;
  return isPdf(response.body) ? null : `${url} answered ${response.contentType || 'no content type'}, not a PDF`;
}

export function brokenPdfChecks(exchanges: readonly Exchange[]): Check[] {
  const latest = new Map(exchanges.filter(({ url }) => namesPdf(url)).map((exchange) => [exchange.url, exchange]));
  return [...latest.values()].flatMap((exchange) => {
    const problem = pdfProblem(exchange);
    return problem === null ? [] : [error('broken-pdf', problem)];
  });
}

const refusesOrFails = (status: number) => status === 403 || status === 429 || (status >= 460 && status < 480) || status >= 500;
const isUnavailable = ({ response }: Exchange) => response === null || refusesOrFails(response.status);

export function unavailableChecks(exchanges: readonly Exchange[]): Check[] {
  const latest = new Map(exchanges.filter(({ url }) => !namesPdf(url)).map((exchange) => [requestKey(exchange), exchange]));
  return [...latest.values()].filter(isUnavailable).map(({ url, response, error: failure }) => warning('source-unreachable', `${url} answered ${response?.status ?? failure ?? 'nothing'}, so its rows were not compared`));
}

export function unreadChecks(result: unknown, exchanges: readonly Exchange[], only: readonly string[] | null): Check[] {
  if (only !== null && Array.isArray(result) && result.length < only.length) return [error('nothing-read', `only ${result.length} of the sources named with --only exist: ${only.join(', ')}`)];
  return exchanges.length === 0 ? [warning('nothing-read', 'the scraper requested no page')] : [];
}

export function missingFileChecks(job: string, result: unknown, totals: readonly Row[]): Check[] {
  if (!isRecord(result) || result.fileUrl !== null || !Array.isArray(result.sets) || result.sets.length > 0) return [];
  const isMastersJob = job === 'wch-masters-totals';
  const stored = totals.filter(({ eventName, ageCategory }) => String(eventName).startsWith(`${result.year} `) && String(ageCategory).startsWith('Masters') === isMastersJob).length;
  return stored > 0 ? [error('nothing-read', `the scraper found no file for ${result.year}, but Convex holds ${stored} of its rows, which the sync keeps`)] : [];
}

export function emptiedStartListChecks(result: unknown, athletes: readonly Row[]): Check[] {
  if (!Array.isArray(result)) return [];
  return result.filter(isRecord).flatMap(({ meet, entries }) => {
    const stored = athletes.filter((athlete) => athlete.meet === meet).length;
    return entries === 0 && stored > 0 ? [error('nothing-parsed', `the start list of ${String(meet)} is empty, but Convex holds ${stored} athletes, which the sync keeps`)] : [];
  });
}

export const brokenLinkCheck = (href: string, page: string): Check => error('broken-pdf', `${page} links to ${href}, which is not an address`);

export const refusedRequestChecks = (refused: readonly string[]): Check[] => refused.map((message) => error('request-refused', message));

export function fallbackChecks(job: string, exchanges: readonly Exchange[]): Check[] {
  if (job !== 'iwf-world-records' || !exchanges.some(({ url }) => new URL(url).hostname.endsWith('wikipedia.org'))) return [];
  return [warning('fallback-source', 'read Wikipedia, not iwf.sport, which the cron job reads first. Set BROWSERLESS_TOKEN to check the same source.')];
}
