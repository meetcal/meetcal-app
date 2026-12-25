import type { UpsertOutcome } from '../../ingest';
import type { RecordClass } from '../parse/recordClass';

export function recordRow<Scope extends { recordType: string } | { wso: string }>(scope: Scope, record: RecordClass) {
  return {
    ...scope,
    ageCategory: record.ageCategory,
    gender: record.gender,
    weightClass: record.weightClass,
    snatchRecord: record.snatchRecord ?? undefined,
    cjRecord: record.cjRecord ?? undefined,
    totalRecord: record.totalRecord ?? undefined,
    snatchBy: record.snatchBy,
    cjBy: record.cjBy,
    totalBy: record.totalBy,
  };
}

export type RowOutcome = Pick<UpsertOutcome, 'wasInsert' | 'wasChanged'>;

export function tally(outcomes: readonly RowOutcome[]): { inserted: number; updated: number; unchanged: number } {
  const inserted = outcomes.filter((outcome) => outcome.wasInsert).length;
  const updated = outcomes.filter((outcome) => !outcome.wasInsert && outcome.wasChanged).length;
  return { inserted, updated, unchanged: outcomes.length - inserted - updated };
}

export type SyncCounts = { inserted: number; updated: number; unchanged: number; deleted: string[]; pruneRefused?: string };

export const syncSummary = (job: string, read: string, { inserted, updated, deleted }: SyncCounts): string =>
  `${job}: ${read}, ${inserted} inserted, ${updated} updated, ${deleted.length} deleted${deleted.length ? ` (${deleted.join(', ')})` : ''}`;
