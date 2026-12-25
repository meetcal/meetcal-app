import * as Effect from 'effect/Effect';

import type { ActionCtx } from '../../_generated/server';
import { internal } from '../../_generated/api';
import { sourcesFailed, type SourceFailure } from '../../lib/cronAlerts';
import type { RecordClass, RecordGroup } from '../parse/recordClass';
import { previewPrune, writeThenPrune, type PruneOptions } from './prune';
import { recordRow, syncSummary, tally, type RowOutcome, type SyncCounts } from './recordRows';
import { SourceUnreadable, storing } from './sourceError';

export type RecordSyncResult = SyncCounts & { records: RecordClass[]; failedSections: string[] };

type RecordSync = {
  job: string;
  recordType: string;
  source: string;
  records: RecordClass[];
  failures: SourceFailure[];
  dryRun: boolean | undefined;
  allowShrink: boolean | undefined;
  groups?: RecordGroup[];
  onFailure?: 'keepStale' | 'pruneReadGroups';
};

const NOTHING_WRITTEN = { inserted: 0, updated: 0, unchanged: 0 };

export const syncRecordType = Effect.fnUntraced(function* (
  ctx: Pick<ActionCtx, 'runMutation'>,
  { job, recordType, source, records, failures, dryRun, allowShrink = false, groups, onFailure = 'keepStale' }: RecordSync,
) {
  const failedSections = failures.map((failure) => failure.source);
  for (const { source: section, error } of failures) console.error(`${job}: ${section}: ${error}`);
  const keepsStale = failures.length > 0 && onFailure === 'keepStale';
  if (records.length === 0) {
    if (failures.length) return yield* Effect.fail(sourcesFailed(`${job}: nothing read from ${source}`, failures));
    return yield* new SourceUnreadable({ message: `${job}: nothing parsed from ${source}` });
  }
  const prune = (options: PruneOptions) =>
    storing(
      (): Promise<{ deleted: string[] }> =>
        ctx.runMutation(internal.ingest.pruneRecords, {
          recordType,
          ...(groups && { groups }),
          keep: records.map(({ ageCategory, gender, weightClass }) => ({ ageCategory, gender, weightClass })),
          ...options,
        }),
    );
  if (dryRun) {
    const previewed: RecordSyncResult = { records, failedSections, ...NOTHING_WRITTEN, ...(keepsStale ? { deleted: [] } : yield* previewPrune(prune, allowShrink)) };
    return previewed;
  }

  const upsert = storing((): Promise<RowOutcome[]> => ctx.runMutation(internal.ingest.upsertRecords, { allowShrink, rows: records.map((record) => recordRow({ recordType }, record)) }));
  const store = keepsStale ? upsert.pipe(Effect.map((written) => ({ written, deleted: [] }))) : writeThenPrune(prune, allowShrink, upsert);
  const { written, deleted } = yield* store.pipe(
    Effect.mapError((error) => sourcesFailed(`${job}: nothing stored`, [...failures, { source: 'sync', error: error.message }])),
  );
  const stored: SyncCounts = { ...tally(written), deleted };
  console.log(syncSummary(job, `${records.length} parsed`, stored));
  if (failures.length) {
    return yield* Effect.fail(sourcesFailed(keepsStale ? `${job}: sections not read, stale classes not pruned` : `${job}: sections not read, the rest was stored`, failures));
  }
  const synced: RecordSyncResult = { records, failedSections, ...stored };
  return synced;
});
