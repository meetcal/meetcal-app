import { itemAt } from '../../lib/json';
import { recordHolder, setHolder, type RecordHolder } from './holder';
import { MONTH_NUMBERS, pad2 } from '../../lib/dates';
import { unescapeHtml } from '../lib/html';
import type { PdfLine, PdfLineOptions } from '../lib/pdf';

export const PAGE_URL = 'https://usamasters.net/masters-records-grand-slam';

export const PDF_OPTIONS = { xTolerance: 2, yTolerance: 2, asDisplayed: true } as const satisfies PdfLineOptions;

export type UsamwRecord = {
  recordType: 'USAMW';
  ageCategory: string;
  gender: string;
  weightClass: string;
  snatchRecord: number | null;
  cjRecord: number | null;
  totalRecord: number | null;
  snatchBy?: RecordHolder;
  cjBy?: RecordHolder;
  totalBy?: RecordHolder;
};

export function discoverRecordPdfs(page: string): { Men: string; Women: string } {
  const html = unescapeHtml(page);
  const urls: { Men?: string; Women?: string } = {};
  for (const match of html.matchAll(/href="([^"]+)"/gi)) {
    const url = unescapeHtml(match[1] ?? '');
    const lower = url.toLowerCase();
    if (!lower.includes('storage.googleapis.com') || !lower.includes('filename=nm') || !lower.includes('.pdf')) continue;
    if (/[-_ ]women(?:[ _-]*\d+)?\.pdf\b/.test(lower)) urls.Women = url;
    else if (/[-_ ]men(?:[ _-]*\d+)?\.pdf\b/.test(lower)) urls.Men = url;
  }
  const { Men, Women } = urls;
  if (!Men || !Women) {
    const missing = (['Men', 'Women'] as const).filter((gender) => !urls[gender]);
    throw new Error(`Could not find national records PDFs for: ${missing.join(', ')}`);
  }
  return { Men, Women };
}

export function ageCategory(text: string): string | null {
  const range = /\b[MW]\s*(\d+)\s*-\s*\d+\b/.exec(text);
  if (range) return `Masters ${range[1]}`;
  const open = /\b[MW]\s*(\d+)\+/.exec(text);
  return open ? `Masters ${open[1]}` : null;
}

const LINE = /^(\d+\+?)\s+(SNA|SNATCH|CNJ|C&J|CLEAN|TOT|TOTAL)\s+(\d+(?:\.\d+)?)\b/i;

const LATEST_TWO_DIGIT_YEAR_IN_THE_2000S = 50;

function recordsDate(text: string): string {
  const match = /^(\d{1,2})-([A-Za-z]{3})[a-z]*-(\d{2}|\d{4})$/.exec(text);
  const month = match ? (MONTH_NUMBERS[itemAt(match, 2).toLowerCase()] ?? 0) : 0;
  if (!match || !month) return text;
  const year = itemAt(match, 3).length === 4 ? Number(match[3]) : Number(match[3]) + (Number(match[3]) <= LATEST_TWO_DIGIT_YEAR_IN_THE_2000S ? 2000 : 1900);
  return `${year}-${pad2(month)}-${itemAt(match, 1).padStart(2, '0')}`;
}

const DATE_WORD = /^(?:\d{1,2}-[A-Za-z]{3,}-\d{2,4}|\d{1,2}\/\d{1,2}\/\d{2,4})$/;

const CELL_GAP = 6;

const letters = (text: string) => text.replace(/\s/g, '');

const joinDate = (text: string) => text.replace(/\b(\d{1,2}-[A-Za-z]{3,}-)\s+(\d{2,4})\b/, '$1$2');

function lineCells(line: PdfLine): string[] | undefined {
  const sizes: number[] = [];
  let end = -Infinity;
  for (const run of line.runs) {
    const size = letters(run.text).length;
    if (sizes.length && run.x - end <= CELL_GAP) sizes[sizes.length - 1] = (sizes[sizes.length - 1] ?? 0) + size;
    else sizes.push(size);
    end = Math.max(end, run.end);
  }
  if (sizes.reduce((a, b) => a + b, 0) !== letters(line.text).length) return undefined;
  const cells: string[] = [];
  let at = 0;
  for (const size of sizes) {
    const from = at;
    for (let seen = 0; seen < size; at++) if (!/\s/.test(line.text[at] ?? '')) seen++;
    cells.push(joinDate(line.text.slice(from, at).trim()));
  }
  return cells.filter(Boolean);
}

const hasDate = (cell: string) => cell.split(' ').some((word) => DATE_WORD.test(word));

function siteAndCompetition(tail: string, cells: string[] | undefined): [site: string | undefined, competition: string] {
  const at = cells?.findIndex(hasDate) ?? -1;
  if (cells && at >= 0) {
    const words = itemAt(cells, at).split(' ');
    const after = [words.slice(words.findIndex((word) => DATE_WORD.test(word)) + 1).join(' '), ...cells.slice(at + 1)].filter(Boolean);
    const site = after[0] ?? '';
    if (after.length >= 2 && /,\s*\S/.test(site) && !/,\s*[A-Z]{2}\s+\S/.test(site) && letters(after.join('')) === letters(tail)) {
      return [site, after.slice(1).join(' ')];
    }
  }
  const site = /^(.+?,\s*[A-Z]{2})\s+(.+)$/.exec(tail);
  return site ? [site[1], (site[2] ?? '')] : [undefined, tail];
}

const NAME_CORRECTIONS: Readonly<Record<string, string>> = {
  'TAN CASTELLANOSYicay': 'TAN CASTELLANOS Yicay',
};

function lineHolder(value: number, rest: string, cells: string[] | undefined): RecordHolder | undefined {
  const words = joinDate(rest.trim()).split(/\s+/).filter(Boolean);
  const at = words.findIndex((word) => DATE_WORD.test(word));
  const written = words.slice(0, at < 0 ? words.length : at).join(' ');
  const name = NAME_CORRECTIONS[written] ?? written;
  if (at < 0) return recordHolder(value, name);
  const [site, competition] = siteAndCompetition(words.slice(at + 1).join(' '), cells);
  return recordHolder(value, name, recordsDate(words[at] ?? ''), competition, site);
}

type Lift = 'snatchRecord' | 'cjRecord' | 'totalRecord';

const LIFT_CORRECTIONS: readonly {
  gender: string;
  ageCategory: string;
  weightClass: string;
  lift: Lift;
  holder: RecordHolder;
  printed: number;
  value: number;
}[] = [
  { gender: 'Women', ageCategory: 'Masters 40', weightClass: '86kg', lift: 'totalRecord', holder: { name: 'ONG Jaquelin', date: '2026-09-24' }, printed: 1744, value: 174 },
  { gender: 'Women', ageCategory: 'Masters 55', weightClass: '69kg', lift: 'snatchRecord', holder: { name: 'NICHOLS Stacy', date: '2026-09-19' }, printed: 488, value: 48 },
];

const HOLDER_OF: Record<Lift, 'snatchBy' | 'cjBy' | 'totalBy'> = { snatchRecord: 'snatchBy', cjRecord: 'cjBy', totalRecord: 'totalBy' };

function correctLifts(record: UsamwRecord): string[] {
  return LIFT_CORRECTIONS.filter(
    (c) =>
      c.gender === record.gender &&
      c.ageCategory === record.ageCategory &&
      c.weightClass === record.weightClass &&
      record[c.lift] === c.printed &&
      record[HOLDER_OF[c.lift]]?.name === c.holder.name &&
      record[HOLDER_OF[c.lift]]?.date === c.holder.date,
  ).map((c) => {
    record[c.lift] = c.value;
    return `${record.gender} ${record.ageCategory} ${record.weightClass} ${c.lift}: printed ${c.printed}, stored ${c.value}`;
  });
}

function weightOrder(weightClass: string): number {
  return Number(weightClass.replace('+kg', '.5').replace('kg', ''));
}

export function parseRecordPages(pages: (string | PdfLine)[][], gender: string, corrections: string[] = []): UsamwRecord[] {
  const byKey = new Map<string, UsamwRecord>();
  for (const page of pages) {
    const nonEmpty = page
      .map((l) => (typeof l === 'string' ? { text: l.trim(), cells: undefined } : { text: l.text.trim(), cells: lineCells(l) }))
      .filter((l) => l.text);
    let age: string | null = null;
    for (const { text } of nonEmpty.slice(0, 8)) {
      age = ageCategory(text);
      if (age) break;
    }
    if (!age) continue;
    for (const { text: line, cells } of nonEmpty) {
      const match = LINE.exec(line);
      if (!match) continue;
      const weightClass = `${match[1]}kg`;
      const key = `${age}|${gender}|${weightClass}`;
      const record = byKey.get(key) ?? {
        recordType: 'USAMW' as const,
        ageCategory: age,
        gender,
        weightClass,
        snatchRecord: null,
        cjRecord: null,
        totalRecord: null,
      };
      const value = Math.trunc(Number(match[3]));
      const lift = itemAt(match, 2).toUpperCase();
      const holder = lineHolder(value, line.slice(match[0].length), cells);
      if (lift.startsWith('SNA')) {
        record.snatchRecord = value;
        setHolder(record, 'snatchBy', holder);
      } else if (lift === 'CNJ' || lift === 'C&J' || lift.startsWith('CLEAN')) {
        record.cjRecord = value;
        setHolder(record, 'cjBy', holder);
      } else if (lift.startsWith('TOT')) {
        record.totalRecord = value;
        setHolder(record, 'totalBy', holder);
      }
      byKey.set(key, record);
    }
  }
  for (const record of byKey.values()) corrections.push(...correctLifts(record));
  const ageNumber = (r: UsamwRecord) => Number(/\d+/.exec(r.ageCategory)![0]);
  return [...byKey.values()].sort(
    (a, b) =>
      (a.gender < b.gender ? -1 : a.gender > b.gender ? 1 : 0) ||
      ageNumber(a) - ageNumber(b) ||
      weightOrder(a.weightClass) - weightOrder(b.weightClass),
  );
}
