import { LIFT_NAMES, liftNamed, recordClass, type LiftName, type ReadLift, type RecordClass, type RecordClassName, type RecordGroup } from '../lib/recordClass';
import { errorMessage } from '../../lib/errors';
import { isRecord, kindOf } from '../../lib/json';
import type { SourceFailure } from '../../lib/cronAlerts';
import type { Cell, Sheet } from '../../lib/xlsx';
import { isValidIsoDate } from '../../lib/validation';
import { parseHtml } from '../lib/html';
import { recordHolder } from './holder';
import { formatWeightClass } from './records';
import { documentDay } from './wchDates';

export const WCH_RECORDS_PAGE = 'https://weightliftingcanada.ca/events-results/';
export const WCH_RECORDS_MEDIA_API =
  'https://weightliftingcanada.ca/wp-json/wp/v2/media?search=Records&mime_type=application/vnd.openxmlformats-officedocument.spreadsheetml.sheet&orderby=date&order=desc&per_page=20';

export type ParsedWchRecords = { records: RecordClass[]; failures: SourceFailure[] };

export type LabelledLift = ReadLift & { lift: LiftName };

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

export function wchRecordClass(name: RecordClassName, lifts: readonly LabelledLift[], { allowMissing }: { allowMissing: boolean }): RecordClass | null {
  const read = new Map<LiftName, ReadLift>();
  for (const { lift, value, by } of lifts) {
    if (read.has(lift)) throw new Error(`${name.weightClass} lists its ${lift} twice`);
    read.set(lift, { value, by });
  }
  const [snatch, cj, total] = LIFT_NAMES.map((lift) => read.get(lift));
  if (!snatch || !cj || !total) throw new Error(`${name.weightClass} has no ${LIFT_NAMES.filter((lift) => !read.has(lift)).join(', ')}`);
  const unset = LIFT_NAMES.filter((lift) => read.get(lift)?.value === null);
  if (allowMissing && unset.length === LIFT_NAMES.length) return null;
  if (!allowMissing && unset.length > 0) throw new Error(`${name.weightClass} has no ${unset.length === LIFT_NAMES.length ? 'record' : unset.join(', ')}`);
  return recordClass(name, { snatch, cj, total });
}

export const NATIONAL_AGES = ['Junior', 'Senior'] as const;
export const GENDERS = ['Women', 'Men'] as const;

const REQUIRED_COLUMNS = ['category', 'lift', 'record', 'athlete', 'date'] as const;

export function nationalGroup(title: string): RecordGroup | null {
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

function readBlock(block: Block, group: RecordGroup): RecordClass[] {
  const [header, ...rows] = block.rows;
  const columns = columnsOf(header);
  const at = (row: readonly Cell[], name: string) => {
    const index = columns.get(name);
    return index === undefined ? undefined : row[index];
  };
  const classes = new Map<string, LabelledLift[]>();
  for (const row of rows) {
    const weightClass = wchWeightClass(cellText(at(row, 'category')));
    const liftName = cellText(at(row, 'lift'));
    const lift = liftNamed(liftName);
    if (!lift) throw new Error(`${weightClass} has an unreadable lift ${JSON.stringify(liftName)}`);
    const value = recordValue(at(row, 'record'));
    const by = recordHolder(value, cellText(at(row, 'athlete')), wchRecordDate(at(row, 'date')), cellText(at(row, 'session')));
    const lifts = classes.get(weightClass) ?? [];
    lifts.push({ lift, value, by });
    classes.set(weightClass, lifts);
  }
  if (classes.size === 0) throw new Error('lists no weight classes');
  return [...classes].flatMap(([weightClass, lifts]) => wchRecordClass({ ...group, weightClass }, lifts, { allowMissing: false }) ?? []);
}

export function parseWchNationalRecords(sheets: readonly Sheet[]): ParsedWchRecords {
  const sheet = sheets.find((s) => s.name.trim().toLowerCase() === 'records');
  if (!sheet) throw new Error(`the records workbook has no Records sheet (it has ${sheets.map((s) => JSON.stringify(s.name)).join(', ') || 'none'})`);
  const records: RecordClass[] = [];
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
