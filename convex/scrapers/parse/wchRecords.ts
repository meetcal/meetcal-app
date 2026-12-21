import { errorMessage } from '../../lib/errors';
import { isRecord, kindOf } from '../../lib/json';
import type { SourceFailure } from '../../lib/cronAlerts';
import type { Cell, Sheet } from '../../lib/xlsx';
import { isValidIsoDate } from '../../lib/validation';
import { WCH_FEDERATION } from '../../lib/wch';
import { parseHtml } from '../lib/html';
import { recordHolder, type RecordHolder } from './holder';
import { formatWeightClass } from './records';
import { documentDay } from './wchDates';

export const WCH_RECORDS_PAGE = 'https://weightliftingcanada.ca/events-results/';
export const WCH_RECORDS_MEDIA_API =
  'https://weightliftingcanada.ca/wp-json/wp/v2/media?search=Records&mime_type=application/vnd.openxmlformats-officedocument.spreadsheetml.sheet&orderby=date&order=desc&per_page=20';

export type WchRecord = {
  recordType: typeof WCH_FEDERATION;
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

export type ParsedWchRecords = { records: WchRecord[]; failures: SourceFailure[] };

export type LiftField = 'snatchRecord' | 'cjRecord' | 'totalRecord';

const HOLDER_OF: Record<LiftField, 'snatchBy' | 'cjBy' | 'totalBy'> = { snatchRecord: 'snatchBy', cjRecord: 'cjBy', totalRecord: 'totalBy' };

const LIFT_FIELDS: readonly LiftField[] = ['snatchRecord', 'cjRecord', 'totalRecord'];

export type ReadLift = { field: LiftField; value: number | null; holder: RecordHolder | undefined };

type WchClass = { ageCategory: string; gender: string; weightClass: string };

export const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

const XLSX = /\.xlsx(?:$|[?#])/i;

export function recordsWorkbookLink(html: string): string | null {
  const links = parseHtml(html)
    .querySelectorAll('a')
    .filter((a) => squash(a.text).toUpperCase() === 'RECORDS' && XLSX.test(a.getAttribute('href') ?? ''));
  const hrefs = [...new Set(links.map((a) => a.getAttribute('href') ?? ''))];
  if (hrefs.length > 1) throw new Error(`the records page links ${hrefs.length} different RECORDS workbooks: ${hrefs.join(', ')}`);
  return hrefs[0] ?? null;
}

export function newestRecordsWorkbook(payload: unknown): string {
  if (!Array.isArray(payload)) throw new Error(`the WordPress media API answered ${kindOf(payload)}, not a list`);
  const workbooks = payload.flatMap((item: unknown) => {
    const url = isRecord(item) ? item.source_url : undefined;
    const date = isRecord(item) ? item.date : undefined;
    if (typeof url !== 'string' || typeof date !== 'string' || !XLSX.test(url) || !/records/i.test(url)) return [];
    return [{ url, date }];
  });
  const newest = workbooks.sort((a, b) => b.date.localeCompare(a.date))[0];
  if (!newest) throw new Error('neither the records page nor the WordPress media API names a records workbook');
  return newest.url;
}

export function wchRecordDate(cell: Cell | undefined): string | undefined {
  if (typeof cell === 'number') return documentDay(String(cell), null, true) ?? undefined;
  const text = squash(cell ?? '');
  return isValidIsoDate(text) ? text : undefined;
}

export function wchWeightClass(raw: string): string {
  const weightClass = formatWeightClass(squash(raw));
  if (weightClass === null) throw new Error(`unreadable weight class ${JSON.stringify(raw)}`);
  return weightClass;
}

export function wchRecordClass(group: WchClass, lifts: readonly ReadLift[], { allowMissing }: { allowMissing: boolean }): WchRecord | null {
  const read = new Map<LiftField, ReadLift>();
  for (const lift of lifts) {
    if (read.has(lift.field)) throw new Error(`${group.weightClass} lists its ${lift.field} twice`);
    read.set(lift.field, lift);
  }
  const missing = LIFT_FIELDS.filter((field) => !read.has(field));
  if (missing.length) throw new Error(`${group.weightClass} has no ${missing.join(', ')}`);
  if ([...read.values()].every((lift) => lift.value === null)) {
    if (allowMissing) return null;
    throw new Error(`${group.weightClass} has no record`);
  }
  const record: WchRecord = { recordType: WCH_FEDERATION, ...group, snatchRecord: null, cjRecord: null, totalRecord: null };
  for (const { field, value, holder } of read.values()) {
    if (value === null && !allowMissing) throw new Error(`${group.weightClass} has no ${field}`);
    record[field] = value;
    if (holder) record[HOLDER_OF[field]] = holder;
  }
  return record;
}

export const NATIONAL_AGES = ['Junior', 'Senior'] as const;
export const GENDERS = ['Women', 'Men'] as const;

const NATIONAL_LIFTS: Record<string, LiftField> = {
  snatch: 'snatchRecord',
  'clean & jerk': 'cjRecord',
  'clean and jerk': 'cjRecord',
  total: 'totalRecord',
};

const REQUIRED_COLUMNS = ['category', 'lift', 'record', 'athlete', 'date'] as const;

export function nationalGroup(title: string): { ageCategory: string; gender: string } | null {
  const match = /^(Junior|Senior) (Women|Men)$/i.exec(squash(title));
  if (!match) return null;
  const age = (match[1] ?? '').toLowerCase() === 'junior' ? 'Junior' : 'Senior';
  return { ageCategory: age, gender: (match[2] ?? '').toLowerCase() === 'men' ? 'Men' : 'Women' };
}

const cellText = (cell: Cell | undefined) => squash(String(cell ?? ''));

type Block = { title: string; rows: (readonly Cell[])[] };

function blocksOf(rows: readonly (readonly Cell[])[]): Block[] {
  const blocks: Block[] = [];
  for (const row of rows) {
    const filled = row.filter((cell) => cellText(cell) !== '');
    if (filled.length === 0) continue;
    const isTitle = filled.length === 1 && typeof row[0] === 'string' && cellText(row[0]) !== '';
    if (isTitle) blocks.push({ title: cellText(row[0]), rows: [] });
    else if (blocks.length === 0) throw new Error(`the Records sheet has a row before any block title: ${JSON.stringify(row)}`);
    else blocks[blocks.length - 1]?.rows.push(row);
  }
  return blocks;
}

function columnsOf(header: readonly Cell[] | undefined): Map<string, number> {
  const columns = new Map((header ?? []).map((cell, index) => [cellText(cell).toLowerCase(), index]));
  const missing = REQUIRED_COLUMNS.filter((name) => !columns.has(name));
  if (missing.length) throw new Error(`header ${JSON.stringify(header ?? [])} has no ${missing.join(', ')} column`);
  return columns;
}

function recordValue(cell: Cell | undefined): number {
  const value = typeof cell === 'number' ? cell : Number(cellText(cell));
  if (!Number.isFinite(value) || value <= 0) throw new Error(`unreadable record ${JSON.stringify(cell ?? '')}`);
  return value;
}

function readBlock(block: Block, group: { ageCategory: string; gender: string }): WchRecord[] {
  const [header, ...rows] = block.rows;
  const columns = columnsOf(header);
  const at = (row: readonly Cell[], name: string) => {
    const index = columns.get(name);
    return index === undefined ? undefined : row[index];
  };
  const classes = new Map<string, ReadLift[]>();
  for (const row of rows) {
    const weightClass = wchWeightClass(cellText(at(row, 'category')));
    const liftName = cellText(at(row, 'lift'));
    const field = NATIONAL_LIFTS[liftName.toLowerCase()];
    if (!field) throw new Error(`${weightClass} has an unreadable lift ${JSON.stringify(liftName)}`);
    const value = recordValue(at(row, 'record'));
    const holder = recordHolder(value, cellText(at(row, 'athlete')), wchRecordDate(at(row, 'date')), cellText(at(row, 'session')));
    const lifts = classes.get(weightClass) ?? [];
    lifts.push({ field, value, holder });
    classes.set(weightClass, lifts);
  }
  if (classes.size === 0) throw new Error('lists no weight classes');
  return [...classes].flatMap(([weightClass, lifts]) => wchRecordClass({ ...group, weightClass }, lifts, { allowMissing: false }) ?? []);
}

export function parseWchNationalRecords(sheets: readonly Sheet[]): ParsedWchRecords {
  const sheet = sheets.find((s) => s.name.trim().toLowerCase() === 'records');
  if (!sheet) throw new Error(`the records workbook has no Records sheet (it has ${sheets.map((s) => JSON.stringify(s.name)).join(', ') || 'none'})`);
  const records: WchRecord[] = [];
  const failures: SourceFailure[] = [];
  const read = new Set<string>();
  for (const block of blocksOf(sheet.rows)) {
    const group = nationalGroup(block.title);
    if (!group) {
      failures.push({ source: `block ${block.title}`, error: `${JSON.stringify(block.title)} is not a block the parser knows (parse/wchRecords.ts nationalGroup); its rows were not stored` });
      continue;
    }
    const source = `${group.ageCategory} ${group.gender}`;
    if (read.has(source)) {
      failures.push({ source, error: 'the workbook lists this block twice' });
      continue;
    }
    read.add(source);
    try {
      records.push(...readBlock(block, group));
    } catch (error) {
      failures.push({ source, error: errorMessage(error) });
    }
  }
  for (const age of NATIONAL_AGES) {
    for (const gender of GENDERS) {
      if (!read.has(`${age} ${gender}`)) failures.push({ source: `${age} ${gender}`, error: 'not in the workbook' });
    }
  }
  return { records, failures };
}
