import { parseCsvDicts } from '../../lib/csv';
import { isoDateOf } from '../../../lib/dates';
import { recordDate, recordHolder, recordLift } from '../holder';
import { liftNamed, recordClass, setLift } from '../recordClass';
import type { WsoRecord } from './common';

export function normalizeAgeGroup(raw: string): string {
  const ageGroup = raw.trim();
  const upper = ageGroup.toUpperCase();
  if (upper.startsWith('JR')) return ageGroup.replace('JR', 'Junior').replace('jr', 'Junior');
  if (upper.startsWith('OPEN')) {
    const match = /^(open)(.*)$/is.exec(ageGroup);
    if (match) return `Senior${match[2]}`;
  }
  const masters = /^[MW](\d+)(.*)$/is.exec(ageGroup);
  if (masters) return `Masters ${masters[1]}${masters[2]}`;
  return ageGroup;
}

export type FlatColumns = { age: string; gender: string; min: string; max: string; lift: string; record: string; name?: string; date?: string; location?: string; end?: string };

export const FLAT_COLUMNS: FlatColumns = {
  age: 'ageGroup',
  gender: 'gender',
  min: 'bodyWeightMin',
  max: 'bodyWeightMax',
  lift: 'lift',
  record: 'record',
  name: 'name',
  date: 'date',
  location: 'place',
  end: 'endDate',
};

export function parseFlatSheet(csv: string, wso: string, columns: FlatColumns = FLAT_COLUMNS, today: Date = new Date()): WsoRecord[] {
  const grouped = new Map<string, WsoRecord>();
  const todayIso = isoDateOf(today.getTime());
  for (const row of parseCsvDicts(csv)) {
    const ended = columns.end ? recordDate(row[columns.end]) : undefined;
    if (ended && /^\d{4}-\d{2}-\d{2}$/.test(ended) && ended < todayIso) continue;
    const ageRaw = (row[columns.age] ?? '').trim();
    const genderRaw = (row[columns.gender] ?? '').trim();
    const weightMin = (row[columns.min] ?? '').trim();
    const weightMax = (row[columns.max] ?? '').trim();
    const lift = liftNamed(row[columns.lift] ?? '');
    const value = (row[columns.record] ?? '').trim();
    if (!ageRaw || !genderRaw) continue;
    const gender = genderRaw === 'F' ? 'Women' : genderRaw === 'M' ? 'Men' : null;
    if (!gender) continue;
    const age = normalizeAgeGroup(ageRaw);
    if (age.includes('ADAP')) continue;
    let weightClass: string;
    if (!weightMax && weightMin) weightClass = `${weightMin}+`;
    else if (weightMax) weightClass = weightMax.includes('>') ? `${weightMax.replaceAll('>', '')}+` : weightMax;
    else continue;
    if (!lift) continue;
    const key = JSON.stringify([age, gender, weightClass]);
    const entry = grouped.get(key) ?? recordClass({ wso, ageCategory: age, gender, weightClass });
    const record = value ? recordLift(value) : null;
    const at = (column: string | undefined) => (column ? row[column] : undefined);
    const holder = columns.name && columns.name in row ? recordHolder(record, at(columns.name), at(columns.date), at(columns.location)) : undefined;
    setLift(entry, lift, record, holder);
    grouped.set(key, entry);
  }
  return [...grouped.values()];
}
