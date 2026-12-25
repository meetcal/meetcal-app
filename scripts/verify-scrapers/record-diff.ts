import { canonicalJson, isRecord, typedKeys } from '../../convex/lib/json';
import { federationOfRow } from '../../convex/lib/federations';
import type { Row, VerifiedTable } from './jobs';
import type { RecordChange, FieldChange } from './report';
import type { StoredRow } from './memory-convex';

const BOOKKEEPING_FIELDS: ReadonlySet<string> = new Set(['_id', '_creationTime', 'updatedAt', 'checkedAt', 'changedAt']);

const text = (value: unknown) => (typeof value === 'string' || typeof value === 'number' ? String(value) : '');
const classOf = (row: Row) => [row.ageCategory, row.gender, row.weightClass].map(text).filter(Boolean).join(' ');
const federationText = (row: Row) => federationOfRow(typeof row.federation === 'string' ? row.federation : undefined);

const ROW_LABELS: Readonly<Record<VerifiedTable, (row: Row) => string>> = {
  meets: (row) => text(row.name),
  athletes: (row) => `${text(row.meet)}: ${text(row.name)}`,
  sport80_entrants: (row) => `${text(row.meet)}: ${text(row.name)}`,
  standards: (row) => `${federationText(row)}: ${classOf(row)}`,
  qualifying_totals: (row) => `${text(row.eventName)}: ${classOf(row)}`,
  records: (row) => `${text(row.recordType)}: ${classOf(row)}`,
  wso_records: (row) => `${text(row.wso)}: ${classOf(row)}`,
  intl_rankings: (row) => `${text(row.meet)}, ${text(row.ageCategory)} ${text(row.gender)}: ${text(row.ranking)} ${text(row.name)}`,
  watched_pages: (row) => text(row.url),
};

export const rowLabel = (table: VerifiedTable, row: Row) => ROW_LABELS[table](row);

const flattened = (row: Row): Row =>
  Object.fromEntries(Object.entries(row).flatMap(([field, value]) => (isRecord(value) ? Object.entries(value).map(([inner, item]) => [`${field}.${inner}`, item]) : [[field, value]])));

export const recordContent = (row: Row): Row => Object.fromEntries(Object.entries(row).filter(([field]) => !BOOKKEEPING_FIELDS.has(field)));

function fieldChanges(stored: Row, synced: Row): FieldChange[] {
  const [before, after] = [flattened(recordContent(stored)), flattened(recordContent(synced))];
  const fields = [...new Set([...typedKeys(before), ...typedKeys(after)])].sort();
  return fields
    .filter((field) => canonicalJson(before[field]) !== canonicalJson(after[field]))
    .map((field) => ({ field, before: before[field] ?? null, after: after[field] ?? null }));
}

export function recordChanges(table: VerifiedTable, before: readonly StoredRow[], after: readonly StoredRow[]): RecordChange[] {
  const old = new Map(before.map((row) => [row._id, row]));
  const kept = new Set(after.map((row) => row._id));
  const changes: RecordChange[] = [];
  for (const row of after) {
    const stored = old.get(row._id);
    const fields = fieldChanges(stored ?? {}, row);
    if (!stored) changes.push({ table, kind: 'add', key: rowLabel(table, row), fields });
    else if (fields.length) changes.push({ table, kind: 'update', key: rowLabel(table, row), fields });
  }
  for (const row of before) if (!kept.has(row._id)) changes.push({ table, kind: 'remove', key: rowLabel(table, row), fields: fieldChanges(row, {}) });
  return changes;
}
