import { genderNamedByWords, type Gender } from './gender';
import { normalizeName } from './names';

export const WCH_FEDERATION = 'WCH';

export const WCH_SOURCES = ['bc', 'ab', 'sk', 'mb', 'on', 'qc', 'ns', 'masters', 'national', 'ontarioArchive', 'clubChallenge', 'regionalArchive'] as const;
export type WchSource = (typeof WCH_SOURCES)[number];

export const ALBERTA_RANKINGS = 'https://docs.google.com/spreadsheets/d/e/2PACX-1vQANNdom0Tcg8SnjQck6d2VCHBO07yaC9eR6szFPugmAAY_iRbaqbuOHAv4HhodWWKyYIr95AO5EAm7/pubhtml';
export const BC_RECORDS_URL = 'https://bcweightlifting.ca/records';
export const NOVA_SCOTIA_RECORDS = 'https://nsweightlifting.ca/provincial-records/';
export const NOVA_SCOTIA_SHEET = '1hQjbbuP6mo2NP8YszTg8nF-cjYy3d-cVxfG6odT7Zj0';
export const SK_RESULTS_URL = 'https://www.saskweightlifting.com/results';
export const QC_EVENTS_URL = 'https://www.fedhaltero.qc.ca/events';
export const ONTARIO_MASTERS = 'https://www.onweightlifting.ca/canadian-masters';
export const ONTARIO_SENIORS = 'https://www.onweightlifting.ca/canadian-seniors';
export const ON_RESULTS_URL = 'https://www.onweightlifting.ca/ontario-results';
export const ON_RECORDS_URL = 'https://www.onweightlifting.ca/records';

export function wchFullName(text: string): string {
  const spaced = text.replace(/\s+/g, ' ').trim();
  const comma = /^([^,]+),\s*(.+)$/.exec(spaced);
  if (comma) return `${comma[2]} ${comma[1]}`.trim();
  return spaced.replace(/^([\p{Lu}'’-]+(?: [\p{Lu}'’-]+)*) (\p{Lu}\p{Ll}.*)$/u, '$2 $1');
}

export const WCH_ID_PREFIX = 'wch-';

type Affiliation = { wchProvince?: string; wchBirthYear?: number | null; wchAffiliationConflict?: true };

export function sharedAffiliation(group: readonly Affiliation[]) {
  const provinces = new Set(group.map((row) => row.wchProvince).filter((province) => province !== undefined));
  const years = new Set(group.map((row) => row.wchBirthYear).filter((year) => year != null));
  const [province] = provinces;
  const [year] = years;
  const conflict = provinces.size > 1 || years.size > 1 || group.some((row) => row.wchAffiliationConflict);
  return { conflict, province: conflict ? undefined : province, born: conflict ? undefined : year };
}

export function clearConflictingAffiliations<T extends { name: string }>(rows: readonly T[], evidence: (row: T) => Affiliation, clear: (row: T) => void) {
  const byName = new Map<string, T[]>();
  for (const row of rows) {
    const key = normalizeName(row.name);
    const named = byName.get(key);
    if (named) named.push(row);
    else byName.set(key, [row]);
  }
  for (const named of byName.values()) {
    if (named.length > 1 && sharedAffiliation(named.map(evidence)).conflict) named.forEach(clear);
  }
}

export const wchHyphens = (text: string) => text.replace(/[-\u00ad‐‑]+/g, '-');

export const withoutWchNotes = (text: string) =>
  wchHyphens(text)
    .replace(/^(?:N\/A|à venir|inv\.?)$|\s*-\s*Guest(?: Lifter)?\b|\(\s*(?:Guest(?: Lifter)?|inv(?:it[ée]e?)?\.?|nat\.)\s*\)|(?:^|\s+)(?:Inv\.?|Invit[ée]e?)$|\bGuest Lifter\b/gi, ' ')
    .trim();

type Performance = { name: string; bodyWeight?: number | null; snatchBest?: number | null; cjBest?: number | null; total?: number | null };

export function agreedWchWeight(left: number, right: number): number | null {
  if (left === right) return left;
  if (Math.abs(left - right) > 0.5 || Number.isInteger(left) === Number.isInteger(right)) return null;
  return Number.isInteger(left) ? right : left;
}

export function wchPerformanceKey(row: Performance, name = row.name): string {
  return JSON.stringify([normalizeName(name), row.bodyWeight, row.snatchBest, row.cjBest, row.total]);
}

export function wchPerformanceGroups<T extends Performance>(rows: readonly T[], division: (row: T) => string | null, omitWeight = false): T[][] {
  const groups = new Map<string, Map<Gender | null, T[]>>();
  for (const row of rows) {
    const key = wchPerformanceKey(omitWeight ? { ...row, bodyWeight: null } : row);
    const byGender = groups.get(key) ?? new Map<Gender | null, T[]>();
    const gender = genderNamedByWords(division(row)?.toLowerCase() ?? '', 'division');
    const list = byGender.get(gender) ?? [];
    list.push(row);
    byGender.set(gender, list);
    groups.set(key, byGender);
  }
  const result: T[][] = [];
  for (const groupsByGender of groups.values()) {
    const lists = [...groupsByGender.values()];
    if (groupsByGender.has('Men') && groupsByGender.has('Women')) result.push(...lists);
    else result.push(lists.flat());
  }
  return result;
}

export function contradictsWchBest(best: number, attempts: readonly (number | null | undefined)[]): boolean {
  return best > 0 && attempts.every((attempt) => attempt != null && attempt !== 0) && !attempts.includes(best);
}

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

function fnv1a(text: string): string {
  let hash = FNV_OFFSET;
  for (const byte of new TextEncoder().encode(text)) hash = Math.imul(hash ^ byte, FNV_PRIME) >>> 0;
  return hash.toString(16).padStart(8, '0');
}

export const meetTitleKey = (title: string): string =>
  title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

export const wchEventId = (title: string, date: string): string => `${WCH_ID_PREFIX}${date.replaceAll('-', '')}-${fnv1a(meetTitleKey(title))}`;
