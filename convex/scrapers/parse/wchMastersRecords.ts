import { errorMessage } from '../../lib/errors';
import type { SourceFailure } from '../../lib/cronAlerts';
import { parseHtml, type HTMLElement } from '../lib/html';
import { recordHolder } from './holder';
import { GENDERS, squash, wchRecordClass, wchRecordDate, wchWeightClass, type LiftField, type ParsedWchRecords, type ReadLift, type WchRecord } from './wchRecords';

export const WCHM_RECORDS_PAGE = 'https://wchm.ca/wchm-weightlifting-records/';

const WCHM_RECORD_AGES = [30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 85, 90, 95] as const;

const MASTERS_LIFTS: Record<string, LiftField> = { SNATCH: 'snatchRecord', CLEANJERK: 'cjRecord', TOTAL: 'totalRecord' };

const COLUMNS = ['agegroup', 'gender', 'lift', 'record', 'name', 'date', 'place', 'event', 'weightclass'] as const;

type Column = (typeof COLUMNS)[number];

const GENDER_CODES: Record<string, (typeof GENDERS)[number]> = { M: 'Men', F: 'Women', W: 'Women' };

export function mastersGroup(ageGroup: string): { ageCategory: string; gender: string } | null {
  const match = /^([MW])(\d+)$/i.exec(squash(ageGroup));
  const age = Number(match?.[2]);
  if (!match || !(WCHM_RECORD_AGES as readonly number[]).includes(age)) return null;
  return { ageCategory: `Masters ${age}`, gender: (match[1] ?? '').toUpperCase() === 'M' ? 'Men' : 'Women' };
}

function recordsTable(html: string): { columns: Map<Column, number>; width: number; rows: HTMLElement[] } {
  const tables = parseHtml(html)
    .querySelectorAll('table')
    .map((table) => ({ table, headers: table.querySelectorAll('thead th').map((th) => squash(th.text).toLowerCase()) }))
    .filter(({ headers }) => COLUMNS.every((column) => headers.includes(column)));
  const [found, ...others] = tables;
  if (!found || others.length) throw new Error(`wch-records: expected one masters records table on the page, found ${tables.length}`);
  const columns = new Map(COLUMNS.map((column) => [column, found.headers.indexOf(column)]));
  return { columns, width: found.headers.length, rows: found.table.querySelectorAll('tbody tr') };
}

function readRow(cell: (name: Column) => string, group: { ageCategory: string; gender: string }): { weightClass: string; lift: ReadLift } {
  if (GENDER_CODES[cell('gender').toUpperCase()] !== group.gender) throw new Error(`a ${cell('agegroup')} row has gender ${JSON.stringify(cell('gender'))}`);
  const weightClass = wchWeightClass(cell('weightclass'));
  const field = MASTERS_LIFTS[cell('lift').toUpperCase()];
  if (!field) throw new Error(`${weightClass} has an unreadable lift ${JSON.stringify(cell('lift'))}`);
  const text = cell('record');
  const value = text === '' ? null : Number(text);
  if (value !== null && (!Number.isFinite(value) || value <= 0)) throw new Error(`${weightClass} has an unreadable record ${JSON.stringify(text)}`);
  const holder = recordHolder(value, cell('name'), wchRecordDate(cell('date')), cell('event'), cell('place'));
  return { weightClass, lift: { field, value, holder } };
}

export function parseWchMastersRecords(html: string): ParsedWchRecords {
  const { columns, width, rows } = recordsTable(html);
  const failures: SourceFailure[] = [];
  const unknown = new Set<string>();
  const sections = new Map<string, { group: { ageCategory: string; gender: string }; classes: Map<string, ReadLift[]>; error?: string }>();
  for (const row of rows) {
    const cells = row.querySelectorAll('td').map((td) => squash(td.text));
    const cell = (name: Column) => cells[columns.get(name) ?? -1] ?? '';
    const group = mastersGroup(cell('agegroup'));
    if (!group) {
      unknown.add(cell('agegroup'));
      continue;
    }
    const source = `${group.ageCategory} ${group.gender}`;
    const section = sections.get(source) ?? { group, classes: new Map<string, ReadLift[]>() };
    sections.set(source, section);
    if (section.error !== undefined) continue;
    try {
      if (cells.length !== width) throw new Error(`a row has ${cells.length} cells where the header has ${width}`);
      const read = readRow(cell, group);
      section.classes.set(read.weightClass, [...(section.classes.get(read.weightClass) ?? []), read.lift]);
    } catch (error) {
      section.error = errorMessage(error);
    }
  }
  for (const ageGroup of unknown) {
    failures.push({ source: `age group ${ageGroup}`, error: `${JSON.stringify(ageGroup)} is not an age group the parser knows (parse/wchMastersRecords.ts mastersGroup); its rows were not stored` });
  }
  const records: WchRecord[] = [];
  for (const [source, { group, classes, error }] of sections) {
    try {
      if (error !== undefined) throw new Error(error);
      records.push(...[...classes].flatMap(([weightClass, lifts]) => wchRecordClass({ ...group, weightClass }, lifts, { allowMissing: true }) ?? []));
    } catch (failure) {
      failures.push({ source, error: errorMessage(failure) });
    }
  }
  for (const age of WCHM_RECORD_AGES) {
    for (const gender of GENDERS) {
      if (!sections.has(`Masters ${age} ${gender}`)) failures.push({ source: `Masters ${age} ${gender}`, error: 'not on the page' });
    }
  }
  return { records, failures };
}
