import { LIFT_NAMES, liftOf, recordClass, setLift, type ReadLift, type WsoRecord } from '../../lib/recordClass';
import { itemAt } from '../../../lib/json';
import { parseCsv } from '../../lib/csv';
import { recordHolder, recordLift } from '../holder';
import { squash } from '../../../lib/normalize';

export const NEW_JERSEY_TABS: readonly [name: string, age: string][] = [
  ['Open Records (all ages)', 'Senior'],
  ['Junior Records (15-20)', 'Junior'],
  ['16-17 Youth Records', 'U17'],
  ['14-15 Youth Records', 'U15'],
  ['Under 13 Youth Records', 'U13'],
  ['Under 11 Youth Records', 'U11'],
  ['35-39 Masters Records', 'Masters 35'],
  ['40-44 Masters Records', 'Masters 40'],
  ['45-49 Masters Records', 'Masters 45'],
  ['50-54 Masters Records', 'Masters 50'],
  ['55-59 Masters Records', 'Masters 55'],
  ['60-64 Masters Records', 'Masters 60'],
  ['65-69 Masters Records', 'Masters 65'],
  ['70-74 Masters Records', 'Masters 70'],
  ['75-79 Masters Records', 'Masters 75'],
  ['80-84 Master Records', 'Masters 80'],
  ['85-89 Master Records', 'Masters 85'],
  ['90+ Master Records', 'Masters 90'],
];

const cell = (row: readonly string[], column: number) => (row.length > column ? itemAt(row, column).trim() : '');

function lift(row: readonly string[], column: number): number | null {
  const text = cell(row, column);
  if (!text) return null;
  const value = recordLift(text);
  return value === 0 ? null : value;
}

const NUMERIC_DATE = /\d{1,2}\/\d{1,2}\/\d{2,4}/;
const WORDY_DATE = /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2},?\s+\d{4}/i;

export function splitDateLocation(raw: string): { date?: string; location?: string } {
  const text = squash(raw);
  const match = NUMERIC_DATE.exec(text) ?? WORDY_DATE.exec(text);
  if (!match) return text ? { location: text } : {};
  const rest = `${text.slice(0, match.index)} ${text.slice(match.index + match[0].length)}`.replace(/\s+/g, ' ').replace(/^[\s,]+|[\s,]+$/g, '');
  return rest ? { date: match[0], location: rest } : { date: match[0] };
}

export function parseNewJerseyTab(csv: string, wso: string, age: string): WsoRecord[] {
  const sides = [
    ['Women', 1],
    ['Men', 8],
  ] as const;
  const lastClass: Record<'Men' | 'Women', string | null> = { Men: null, Women: null };
  const records: WsoRecord[] = [];
  parseCsv(csv).forEach((row, i) => {
    if (row.length < 14 || i === 0) return;
    for (const [gender, column] of sides) {
      let weightClass = cell(row, column);
      if (!weightClass) {
        if (!lastClass[gender]) continue;
        weightClass = `${lastClass[gender]}+`;
      }
      const athlete = cell(row, column + 1);
      const { date, location } = splitDateLocation(cell(row, column + 2));
      const readLift = (at: number): ReadLift => {
        const value = lift(row, at);
        return { value, by: recordHolder(value, athlete, date, location) };
      };
      records.push(
        recordClass({ wso, ageCategory: age, gender, weightClass }, { snatch: readLift(column + 3), cj: readLift(column + 4), total: readLift(column + 5) }),
      );
      if (!weightClass.endsWith('+')) lastClass[gender] = weightClass;
    }
  });
  return records;
}

export function consolidateRecords(records: readonly WsoRecord[]): WsoRecord[] {
  const grouped = new Map<string, WsoRecord>();
  for (const record of records) {
    const key = JSON.stringify([record.wso, record.ageCategory, record.gender, record.weightClass]);
    const seen = grouped.get(key);
    if (!seen) {
      grouped.set(key, { ...record });
      continue;
    }
    for (const lift of LIFT_NAMES) {
      const incoming = liftOf(record, lift);
      const current = liftOf(seen, lift).value;
      if (incoming.value !== null && (current === null || incoming.value > current)) setLift(seen, lift, incoming.value, incoming.by);
    }
  }
  return [...grouped.values()];
}
