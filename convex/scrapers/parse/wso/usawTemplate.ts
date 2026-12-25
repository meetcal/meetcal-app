import { liftNamed, recordClass, setLift, type LiftName, type WsoRecord } from '../../lib/recordClass';
import { parseCsv } from '../../lib/csv';
import { recordDate, recordHolder, recordLift } from '../holder';
import { normalizeAgeGroup } from './flat';
import { groupBy } from '../../../lib/groupBy';

const COLUMN = { age: 2, gender: 3, min: 6, max: 7, lift: 8, record: 9, name: 10 } as const;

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

type Row = { age: string; gender: string; min: string; written: string; cell: (index: number) => string; lift: LiftName };

function classNames(rows: readonly Row[], wso: string, warnings: string[]): Map<string, string> {
  const written = new Map<string, { age: string; gender: string; min: string; classes: Set<string> }>();
  for (const row of rows) {
    const key = JSON.stringify([row.age, row.gender, row.min]);
    const group = written.get(key) ?? { age: row.age, gender: row.gender, min: row.min, classes: new Set<string>() };
    group.classes.add(row.written);
    written.set(key, group);
  }
  const ladderOf = ({ age, gender }: { age: string; gender: string }) => JSON.stringify([age, gender]);
  const ladders = groupBy(
    rows.filter(({ min }) => /^\d+(?:\.\d+)?$/.test(min)),
    ladderOf,
  );
  const names = new Map<string, string>();
  for (const [key, { age, gender, min, classes }] of written) {
    const [only] = classes;
    if (only !== undefined && classes.size === 1 && fits(only, min)) {
      names.set(key, only);
      continue;
    }
    const next = (ladders.get(ladderOf({ age, gender })) ?? []).map((row) => Number(row.min)).filter((m) => m > Number(min)).sort((a, b) => a - b)[0];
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
    const lift = liftNamed(cell(COLUMN.lift));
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
    const recordValue = recordLift(cell(COLUMN.record));
    const value = recordValue ? recordValue : null;
    const long = isDate(cell(13));
    const [date, place, event] = long ? [cell(13), cell(14), cell(16)] : [cell(11), cell(12), cell(13)];
    const key = JSON.stringify([age, gender, weightClass]);
    const entry = grouped.get(key) ?? recordClass({ wso, ageCategory: age, gender, weightClass });
    grouped.set(key, entry);
    setLift(entry, lift, value, recordHolder(value, cell(COLUMN.name), date, event, place));
  }
  return { records: [...grouped.values()], warnings };
}
