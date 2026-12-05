import { parseCsv } from '../../lib/csv';
import { recordDate, recordHolder } from '../holder';
import { intOrNull, type WsoRecord } from './common';
import { normalizeAgeGroup } from './flat';

const COLUMN = { age: 2, gender: 3, min: 6, max: 7, lift: 8, record: 9, name: 10 } as const;

const LIFTS: Record<string, 'snatch' | 'cj' | 'total'> = {
  snatch: 'snatch',
  'clean & jerk': 'cj',
  'clean and jerk': 'cj',
  cleanjerk: 'cj',
  'c&j': 'cj',
  total: 'total',
};

const isDate = (text: string | undefined) => /^\d{4}-\d{2}-\d{2}$/.test(recordDate(text) ?? '');

const NO_LIMIT_KG = 300;

function writtenClass(min: string, max: string): string | null {
  if (max.includes('>')) return `${max.replaceAll('>', '')}+`;
  if (max && !(/^\d+$/.test(max) && Number(max) >= NO_LIMIT_KG)) return max;
  return min ? `${min}+` : null;
}

function fits(weightClass: string, min: string): boolean {
  if (weightClass.endsWith('+')) return weightClass === `${min}+`;
  return !/^\d+(?:\.\d+)?$/.test(min) || Number(weightClass) > Number(min);
}

type Row = { age: string; gender: string; min: string; written: string; cell: (index: number) => string; lift: 'snatch' | 'cj' | 'total' };

function classNames(rows: readonly Row[], wso: string, warnings: string[]): Map<string, string> {
  const written = new Map<string, { age: string; gender: string; min: string; classes: Set<string> }>();
  const ladders = new Map<string, number[]>();
  for (const row of rows) {
    const key = JSON.stringify([row.age, row.gender, row.min]);
    const group = written.get(key) ?? { age: row.age, gender: row.gender, min: row.min, classes: new Set<string>() };
    group.classes.add(row.written);
    written.set(key, group);
    const ladder = JSON.stringify([row.age, row.gender]);
    if (/^\d+(?:\.\d+)?$/.test(row.min)) ladders.set(ladder, [...(ladders.get(ladder) ?? []), Number(row.min)]);
  }
  const names = new Map<string, string>();
  for (const [key, { age, gender, min, classes }] of written) {
    const [only] = classes;
    if (only !== undefined && classes.size === 1 && fits(only, min)) {
      names.set(key, only);
      continue;
    }
    const next = (ladders.get(JSON.stringify([age, gender])) ?? []).filter((m) => m > Number(min)).sort((a, b) => a - b)[0];
    const name = next === undefined ? `${min}+` : String(next);
    warnings.push(`${wso} ${age} ${gender} from ${min} kg: the sheet names it ${[...classes].join(', ')}; stored as ${name}`);
    names.set(key, name);
  }
  return names;
}

export function parseUsawTemplate(csv: string, wso: string): { records: WsoRecord[]; warnings: string[] } {
  const parsed: Row[] = [];
  const [, ...lines] = parseCsv(csv);
  for (const line of lines) {
    const cell = (index: number) => (line[index] ?? '').trim();
    const gender = cell(COLUMN.gender) === 'F' ? 'Women' : cell(COLUMN.gender) === 'M' ? 'Men' : null;
    const lift = LIFTS[cell(COLUMN.lift).toLowerCase()];
    if (!cell(COLUMN.age) || !gender || !lift) continue;
    const age = normalizeAgeGroup(cell(COLUMN.age));
    if (age.includes('ADAP')) continue;
    const min = cell(COLUMN.min);
    const written = writtenClass(min, cell(COLUMN.max));
    if (!written) continue;
    parsed.push({ age, gender, min, written, cell, lift });
  }
  const warnings: string[] = [];
  const names = classNames(parsed, wso, warnings);
  const grouped = new Map<string, WsoRecord>();
  for (const { age, gender, min, cell, lift } of parsed) {
    const weightClass = names.get(JSON.stringify([age, gender, min]))!;
    const recordValue = intOrNull(cell(COLUMN.record));
    const value = recordValue ? recordValue : null;
    const long = isDate(cell(13));
    const [date, place, event] = long ? [cell(13), cell(14), cell(16)] : [cell(11), cell(12), cell(13)];
    const key = JSON.stringify([age, gender, weightClass]);
    const entry = grouped.get(key) ?? { wso, ageCategory: age, gender, weightClass: weightClass, snatchRecord: null, cjRecord: null, totalRecord: null };
    grouped.set(key, entry);
    entry[`${lift}Record`] = value;
    const by = recordHolder(value, cell(COLUMN.name), date, event, place);
    if (by) entry[`${lift}By`] = by;
    else delete entry[`${lift}By`];
  }
  return { records: [...grouped.values()], warnings };
}
