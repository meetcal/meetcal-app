import { DAY_MS, isoDaysAfter, isoDateOf } from '../../lib/dates';
import { genderNamedByWords } from '../../lib/gender';
import { isValidIsoDate } from '../../lib/validation';
import { yearOf } from './wchDates';
import { verifiedEdition } from './wchEditions';
import type { ResultFile } from './wchListings';
import { normalizeName } from '../../lib/names';
import { clearConflictingAffiliations, sharedAffiliation, WCH_FEDERATION, wchEventId, wchPerformanceGroups } from '../../lib/wch';
import { categoryLabel, type OwlcmsResult, type OwlcmsResults } from './owlcms';

export const RECHECK_DAYS = 21;
export const MAX_FILE_ATTEMPTS = 3;

export type FileFormat = 'pdf' | 'xlsx' | 'xls';

export type LedgerEntry = { status: 'stored' | 'empty' | 'mirror' | 'failed' | 'unreadable'; attempts: number; date: string | null; checkedAt: number };

export function fileFormat(bytes: Uint8Array): FileFormat | null {
  const magic = String.fromCharCode(...bytes.slice(0, 4));
  if (magic === '\xd0\xcf\x11\xe0' && bytes[4] === 0xa1 && bytes[5] === 0xb1 && bytes[6] === 0x1a && bytes[7] === 0xe1) return 'xls';
  if (magic === '%PDF') return 'pdf';
  if (magic === 'PK\u0003\u0004') return 'xlsx';
  return null;
}

export function isDue(entry: LedgerEntry | undefined, now: number, checkedSince?: number): boolean {
  if (entry === undefined) return true;
  if (checkedSince !== undefined) return entry.checkedAt < checkedSince;
  if (entry.status === 'unreadable') return false;
  if (entry.status === 'failed' && entry.attempts < MAX_FILE_ATTEMPTS) return true;
  return entry.date !== null && entry.date >= isoDateOf(now - RECHECK_DAYS * DAY_MS);
}

const SHOUTED_WORD = /^[\p{Lu}'’-]{2,}$/u;

const capitalized = (part: string) => (part === '' ? part : part.charAt(0) + part.slice(1).toLowerCase());

function speakingCase(word: string): string {
  if (/^(?:II|III|IV)$/.test(word) || !SHOUTED_WORD.test(word) || !/\p{Lu}{2}/u.test(word)) return word;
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

export function meetTitle(title: string): string {
  const named = title.replace(FILE_NAME_PARTS, '').trim();
  let cleaned = (/\s/.test(named) ? named : named.replace(/-+/g, ' ')).replace(/_+/g, ' ').replace(/\s+/g, ' ').trim().replace(RESULTS_PART, '').replace(RESULTS_PREFIX, '');
  for (let previous = ''; previous !== cleaned;) {
    previous = cleaned;
    cleaned = cleaned
      .replace(FILE_NAME_PARTS, '')
      .replace(SPLIT_SUFFIX, '')
      .replace(/\s*[-–—:]?\s*(?:\bdraft|\(combined\))\s*$/i, '')
      .trim();
  }
  return cleaned || title.trim();
}

export type MeetIdentity = { eventId: string; title: string; date: string };

type Listing = Pick<ResultFile, 'title' | 'date' | 'alternatives'>;

export function meetIdentity(listing: Listing, parsed: Pick<OwlcmsResults, 'title' | 'date'>, contentHash: string | null = null): MeetIdentity | null {
  const verified = contentHash && verifiedEdition(contentHash);
  const options = listing.alternatives ? [listing, ...listing.alternatives].filter((item) => parsed.date !== null && item.date === parsed.date) : [listing];
  const selected = verified || (options.length === 1 ? options[0] : undefined);
  if (!selected) return null;
  const title = meetTitle(selected.title.trim() || parsed.title || '');
  const [year, month, day] = (parsed.date ?? '').split('-');
  const transposed = selected.date === `${year}-${day}-${month}`;
  const date = verified || transposed ? selected.date : (parsed.date ?? selected.date);
  if (!title || !date || !isValidIsoDate(date)) return null;
  const advertisedYear = yearOf(title);
  if (!verified && advertisedYear && !date.startsWith(String(advertisedYear)) && !title.includes(date.slice(0, 4))) return null;
  return { eventId: wchEventId(title, date), title, date };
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

export function matchWindow(identity: Pick<MeetIdentity, 'date'> | null, title: string): { from: string; to: string } | null {
  if (identity !== null) return { from: isoDaysAfter(identity.date, -EXACT_MATCH_DAYS), to: isoDaysAfter(identity.date, EXACT_MATCH_DAYS) };
  const year = yearOf(title);
  return year === null ? null : { from: `${year}-01-01`, to: `${year}-12-31` };
}

export const enoughMatched = (matched: number, asked: number) => matched >= MIN_MATCHED && matched >= Math.ceil(asked * MATCH_SHARE);

export type StoredResult = {
  wchProvince?: string;
  wchBirthYear?: number;
  wchAffiliationConflict?: true;
  eventId: string;
  meet: string;
  date: string;
  name: string;
  age: string;
  snatchRank?: number | { age: string; rank: number }[];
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
    ...(result.province ? { wchProvince: result.province } : {}),
    ...(result.affiliationConflict ? { wchAffiliationConflict: result.affiliationConflict } : {}),
    ...(result.born && result.born >= 1900 && result.born <= new Date(Date.now()).getUTCFullYear() ? { wchBirthYear: result.born } : {}),
    ...(result.snatchRank ? { snatchRank: result.snatchRank } : {}),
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

const NARROWEST_FIRST = ['Masters', 'Under 10', 'Under 11', 'Under 12', 'Under 13', 'Under 14', 'Under 15', 'Under 16', 'Under 17', 'Junior', 'Under 23', 'Senior', 'Open'];

const breadth = (age: string) => {
  if (/^Masters \(\d+-\d+\)/.test(age)) return -2;
  if (/^Masters \(\d+\+\)/.test(age)) return -1;
  const index = NARROWEST_FIRST.findIndex((group) => age.startsWith(`${group} `));
  return index < 0 ? NARROWEST_FIRST.length : index;
};

export function narrowerCategory(candidate: string, current: string): boolean {
  if (candidate === current || candidate === 'Unclassified') return false;
  if (current === 'Unclassified') return true;
  if (/^\d+\+?kg$/.test(current)) return candidate.endsWith(' ' + current);
  const gender = genderNamedByWords(current.toLowerCase(), 'division');
  if (!gender || genderNamedByWords(candidate.toLowerCase(), 'division') !== gender) return false;
  return candidate.startsWith(current + ' ') || breadth(candidate) < breadth(current);
}

export function storedResults(results: readonly OwlcmsResult[], meet: { eventId: string; meet: string; date: string }): StoredResult[] {
  const rows = results.map((result) => storedResult(result, meet)).filter((row) => row !== null);
  clearConflictingAffiliations(
    rows,
    (row) => row,
    (row) => {
      row.wchAffiliationConflict = true;
      delete row.wchProvince;
      delete row.wchBirthYear;
    },
  );
  const byLifterAndAge = new Map<string, StoredResult>();
  for (const group of wchPerformanceGroups(rows, (r) => r.age)) {
    const row = group.reduce((kept, next) => (narrowerCategory(next.age, kept.age) ? next : kept));
    if (group.length > 1) {
      const ranks = group.flatMap((entry) => (typeof entry.snatchRank === 'number' ? [{ age: entry.age, rank: entry.snatchRank }] : []));
      if (ranks.some((entry) => entry.age !== row.age)) row.snatchRank = ranks;
      const { province, born } = sharedAffiliation(group);
      if (province) row.wchProvince = province;
      else delete row.wchProvince;
      if (born) row.wchBirthYear = born;
      else delete row.wchBirthYear;
    }
    const key = JSON.stringify([normalizeName(row.name), row.age]);
    if (!byLifterAndAge.has(key)) byLifterAndAge.set(key, row);
  }
  return [...byLifterAndAge.values()];
}
