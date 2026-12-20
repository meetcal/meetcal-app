import type { Cell, Sheet } from '../../lib/xlsx';
import { isRecord, kindOf } from '../../lib/json';
import { unescapeHtml } from '../lib/html';
import { normalizeWeightClass } from './standards';

export const WCH_NATIONAL_STANDARDS_MEDIA_API =
  'https://weightliftingcanada.ca/wp-json/wp/v2/media?search=Standards&per_page=100&_fields=date,source_url,title';

const CHAMPIONSHIPS_MONTH_DAY = '07-01';

type QualifyingTotalRow = { ageCategory: string; gender: string; weightClass: string; qualifyingTotal: number };

export type QualifyingTotalSet = { eventName: string; year: number; ageCategory: string; rows: QualifyingTotalRow[] };

type StandardsFile = { url: string; year: number; date: string };

const LEVELS: Readonly<Record<string, string>> = { senior: 'Senior', junior: 'Junior' };

const yearOf = (text: string): number | null => {
  const match = /(?<!\d)(20\d{2})(?!\d)/.exec(text);
  return match ? Number(match[1]) : null;
};

export function championshipsYear(today: string): number {
  const year = Number(today.slice(0, 4));
  return today.slice(5) < CHAMPIONSHIPS_MONTH_DAY ? year : year + 1;
}

export function nationalStandardsFiles(payload: unknown): StandardsFile[] {
  if (!Array.isArray(payload)) throw new Error(`wch-qualifying-totals: the WordPress media API answered ${kindOf(payload)}, not a list`);
  return payload
    .flatMap((item): StandardsFile[] => {
      if (!isRecord(item) || typeof item.source_url !== 'string' || !/\.xlsx$/i.test(item.source_url)) return [];
      const title = isRecord(item.title) && typeof item.title.rendered === 'string' ? unescapeHtml(item.title.rendered) : '';
      if (!/\bnational\b/i.test(title) || !/\bstandards\b/i.test(title)) return [];
      const year = yearOf(title) ?? yearOf(item.source_url.split('/').pop() ?? '');
      return year === null ? [] : [{ url: item.source_url, year, date: typeof item.date === 'string' ? item.date : '' }];
    })
    .sort((a, b) => b.year - a.year || b.date.localeCompare(a.date));
}

const BLOCK_TITLE = /^(20\d{2})\s+(\w+)\s+National\s+Standards$/i;

const text = (cell: Cell | undefined) => (cell === undefined ? '' : String(cell).trim());

const isBlank = (row: readonly Cell[]) => row.every((cell) => text(cell) === '');

type GenderColumn = { gender: 'Women' | 'Men'; at: number };

function genderColumns(row: readonly Cell[], title: string): GenderColumn[] {
  const columns = (['Women', 'Men'] as const).map((gender) => ({ gender, at: row.findIndex((cell) => text(cell) === gender) }));
  for (const { gender, at } of columns) {
    if (at < 0 || text(row[at + 1]) !== 'Marker' || typeof row[at + 2] !== 'number') {
      throw new Error(`wch-qualifying-totals: ${title} has no "${gender}, Marker, <share>" header (layout changed?)`);
    }
  }
  return columns;
}

function totalOf(row: readonly Cell[], { gender, at }: GenderColumn, ageCategory: string, title: string): QualifyingTotalRow {
  const weightClass = normalizeWeightClass(text(row[at]));
  const total = row[at + 2];
  if (weightClass === null || typeof total !== 'number' || !Number.isInteger(total) || total <= 0) {
    throw new Error(`wch-qualifying-totals: ${title} has an unreadable ${gender} row ${JSON.stringify(row)}`);
  }
  return { ageCategory, gender, weightClass, qualifyingTotal: total };
}

export function parseNationalStandards(sheets: readonly Sheet[]): QualifyingTotalSet[] {
  const rows = sheets.flatMap((sheet) => sheet.rows);
  const sets: QualifyingTotalSet[] = [];
  for (let at = 0; at < rows.length; at++) {
    const title = text(rows[at]?.[0]);
    const match = BLOCK_TITLE.exec(title);
    if (!match) continue;
    const ageCategory = LEVELS[(match[2] ?? '').toLowerCase()];
    if (ageCategory === undefined) throw new Error(`wch-qualifying-totals: unknown level in ${JSON.stringify(title)}`);
    let next = at + 1;
    while (next < rows.length && isBlank(rows[next] ?? [])) next++;
    const columns = genderColumns(rows[next] ?? [], title);
    const totals: QualifyingTotalRow[] = [];
    for (next++; next < rows.length && !isBlank(rows[next] ?? []); next++) {
      const row = rows[next] ?? [];
      totals.push(...columns.filter(({ at: column }) => text(row[column]) !== '').map((column) => totalOf(row, column, ageCategory, title)));
    }
    for (const { gender } of columns) {
      if (!totals.some((total) => total.gender === gender)) throw new Error(`wch-qualifying-totals: ${title} has no ${gender} totals`);
    }
    const year = Number(match[1]);
    sets.push({ eventName: `${year} Canadian ${ageCategory} Championships`, year, ageCategory, rows: totals });
    at = next;
  }
  if (sets.length === 0) throw new Error('wch-qualifying-totals: the workbook has no "<year> Senior/Junior National Standards" block (layout changed?)');
  const names = sets.map((set) => set.eventName);
  if (new Set(names).size !== names.length) throw new Error(`wch-qualifying-totals: the workbook repeats a block (${names.join(', ')})`);
  return sets;
}
