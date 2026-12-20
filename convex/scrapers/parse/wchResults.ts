import { normalizeName } from '../../lib/names';
import { WCH_FEDERATION, wchEventId } from '../../lib/wch';
import { categoryLabel, type OwlcmsResult, type OwlcmsResults } from './owlcms';

export const RECHECK_DAYS = 21;
export const MAX_FILE_ATTEMPTS = 3;

const DAY_MS = 24 * 60 * 60 * 1000;

export type FileFormat = 'pdf' | 'xlsx';

export type LedgerEntry = { status: 'stored' | 'empty' | 'mirror' | 'failed' | 'unreadable'; attempts: number; date: string | null; checkedAt: number };

export function fileFormat(bytes: Uint8Array): FileFormat | null {
  const magic = String.fromCharCode(...bytes.slice(0, 4));
  if (magic === '%PDF') return 'pdf';
  if (magic === 'PK\u0003\u0004') return 'xlsx';
  return null;
}

export function isDue(entry: LedgerEntry | undefined, now: number, checkedSince?: number): boolean {
  if (entry === undefined) return true;
  if (checkedSince !== undefined && entry.checkedAt >= checkedSince) return false;
  if (entry.status === 'failed' && entry.attempts < MAX_FILE_ATTEMPTS) return true;
  return entry.date !== null && entry.date >= new Date(now - RECHECK_DAYS * DAY_MS).toISOString().slice(0, 10);
}

const SHOUTED_WORD = /^[\p{Lu}'’-]{2,}$/u;

const capitalized = (part: string) => (part === '' ? part : part.charAt(0) + part.slice(1).toLowerCase());

function speakingCase(word: string): string {
  if (!SHOUTED_WORD.test(word) || !/\p{Lu}{2}/u.test(word)) return word;
  return word
    .split(/([-'’])/)
    .map((part) => (/^[-'’]$/.test(part) ? part : capitalized(part)))
    .join('');
}

export const displayName = (name: string) => name.split(/\s+/).filter(Boolean).map(speakingCase).join(' ');

const RESULTS_WORDS = String.raw`(?:final\s+)?results?(?:\s*(?:book|package|updated))?`;
const SPLIT_SUFFIX = new RegExp(
  String.raw`\s*[-–—:|]?\s*\b(?:(?:men|women|male|female|hommes|femmes)(?:['’]?s)?(?:\s+results?)?|comprehensive\s+results?|${RESULTS_WORDS}|résultats?)\s*$`,
  'i',
);
const RESULTS_PREFIX = new RegExp(String.raw`^${RESULTS_WORDS}\s+`, 'i');
const RESULTS_PART = /\s+[-–—]\s+r[ée]sultats?\s.*$/i;
const FILE_NAME_PARTS = /\.(?:xlsx?|pdf)$|\s*\(\d{1,2}\)$|\s\d{4}-\d{2}-\d{2}\s\d{1,2}h\d{2}(?:[;\s]\d{2})?$/gi;
const YEAR = /\b(19\d{2}|20\d{2})\b/;

export function meetTitle(title: string): string {
  const named = title.replace(FILE_NAME_PARTS, '').trim();
  let cleaned = (/\s/.test(named) ? named : named.replace(/-+/g, ' ')).replace(/_+/g, ' ').replace(/\s+/g, ' ').trim().replace(RESULTS_PART, '').replace(RESULTS_PREFIX, '');
  for (let previous = ''; previous !== cleaned; ) {
    previous = cleaned;
    cleaned = cleaned.replace(FILE_NAME_PARTS, '').replace(SPLIT_SUFFIX, '').trim();
  }
  return cleaned || title.trim();
}

export const titleYear = (title: string): number | null => {
  const year = YEAR.exec(title)?.[1];
  return year === undefined ? null : Number(year);
};

export type MeetIdentity = { eventId: string; title: string; date: string; approximate: boolean };

export function meetIdentity(listing: { title: string; date: string | null }, parsed: Pick<OwlcmsResults, 'title' | 'date'>, createdDay: string | null): MeetIdentity | null {
  const title = meetTitle(listing.title.trim() === '' ? (parsed.title ?? '') : listing.title);
  if (title === '') return null;
  const exact = parsed.date ?? listing.date;
  if (exact !== null) return { eventId: wchEventId(title, exact), title, date: exact, approximate: false };
  const year = titleYear(title);
  if (createdDay === null || (year !== null && Number(createdDay.slice(0, 4)) !== year)) return null;
  return { eventId: wchEventId(title, `${createdDay.slice(0, 4)}-00-00`), title, date: createdDay, approximate: true };
}

export const MATCH_SAMPLE = 20;
export const MATCH_SHARE = 0.3;
export const MIN_MATCHED = 3;
const EXACT_MATCH_DAYS = 14;

export type MatchSample = { nameKey: string; age: string; total: number };

export function matchSample(rows: readonly { name: string; age: string; total: number }[]): MatchSample[] {
  return rows
    .filter((row) => row.total > 0)
    .map((row) => ({ nameKey: normalizeName(row.name), age: row.age, total: row.total }))
    .sort((a, b) => a.nameKey.localeCompare(b.nameKey) || a.age.localeCompare(b.age))
    .slice(0, MATCH_SAMPLE);
}

const shifted = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

export function matchWindow(identity: Pick<MeetIdentity, 'date' | 'approximate'> | null, title: string): { from: string; to: string } | null {
  if (identity !== null && !identity.approximate) return { from: shifted(identity.date, -EXACT_MATCH_DAYS), to: shifted(identity.date, EXACT_MATCH_DAYS) };
  const year = identity === null ? titleYear(title) : Number(identity.date.slice(0, 4));
  return year === null ? null : { from: `${year}-01-01`, to: `${year}-12-31` };
}

export const enoughMatched = (matched: number, asked: number) => matched >= MIN_MATCHED && matched >= Math.ceil(asked * MATCH_SHARE);

export type StoredResult = {
  eventId: string;
  meet: string;
  date: string;
  name: string;
  age: string;
  bodyWeight?: number;
  snatch1?: number;
  snatch2?: number;
  snatch3?: number;
  snatchBest: number;
  cj1?: number;
  cj2?: number;
  cj3?: number;
  cjBest: number;
  total: number;
  adaptive: false;
  federation: typeof WCH_FEDERATION;
};

const present = (value: number | null) => (value === null ? undefined : value);

function storedResult(result: OwlcmsResult, meet: { eventId: string; meet: string; date: string }): StoredResult | null {
  const age = categoryLabel(result.category);
  const name = displayName(result.name);
  if (age === null || name === '') return null;
  return {
    eventId: meet.eventId,
    meet: meet.meet,
    date: meet.date,
    name,
    age,
    bodyWeight: present(result.bodyWeight),
    snatch1: present(result.snatch1),
    snatch2: present(result.snatch2),
    snatch3: present(result.snatch3),
    snatchBest: result.snatchBest,
    cj1: present(result.cj1),
    cj2: present(result.cj2),
    cj3: present(result.cj3),
    cjBest: result.cjBest,
    total: result.total,
    adaptive: false,
    federation: WCH_FEDERATION,
  };
}

const NARROWEST_FIRST = ['Masters', 'Under 10', 'Under 11', 'Under 13', 'Under 15', 'Under 17', 'Junior', 'Under 23', 'Senior', 'Open'];

const breadth = (age: string) => {
  const index = NARROWEST_FIRST.findIndex((group) => age.startsWith(`${group} `));
  return index < 0 ? NARROWEST_FIRST.length : index;
};

const performanceKey = (row: StoredResult) =>
  JSON.stringify([row.name.toLowerCase(), row.bodyWeight, row.snatch1, row.snatch2, row.snatch3, row.cj1, row.cj2, row.cj3, row.snatchBest, row.cjBest, row.total]);

export function storedResults(results: readonly OwlcmsResult[], meet: { eventId: string; meet: string; date: string }): StoredResult[] {
  const rows = new Map<string, StoredResult>();
  for (const result of results) {
    const row = storedResult(result, meet);
    if (row === null) continue;
    const key = performanceKey(row);
    const kept = rows.get(key);
    if (kept === undefined || breadth(row.age) < breadth(kept.age)) rows.set(key, row);
  }
  const byLifterAndAge = new Map<string, StoredResult>();
  for (const row of rows.values()) {
    const key = JSON.stringify([row.name.toLowerCase(), row.age]);
    if (!byLifterAndAge.has(key)) byLifterAndAge.set(key, row);
  }
  return [...byLifterAndAge.values()];
}
