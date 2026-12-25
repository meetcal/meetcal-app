import type { ActionCtx } from '../../_generated/server';
import { internal } from '../../_generated/api';
import { sourcesFailed, type SourceFailure } from '../../lib/cronAlerts';
import { errorMessage } from '../../lib/errors';
import type { RecordClass, RecordGroup } from '../parse/recordClass';
import { previewPrune, writeThenPrune } from './prune';
import { recordRow, syncSummary, tally, type RowOutcome, type SyncCounts } from './recordRows';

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

export async function syncRecordType(
  ctx: Pick<ActionCtx, 'runMutation'>,
  { job, recordType, source, records, failures, dryRun, allowShrink = false, groups, onFailure = 'keepStale' }: RecordSync,
): Promise<RecordSyncResult> {
  const failedSections = failures.map((failure) => failure.source);
  for (const { source: section, error } of failures) console.error(`${job}: ${section}: ${error}`);
  const keepsStale = failures.length > 0 && onFailure === 'keepStale';
  if (records.length === 0) {
    if (failures.length) throw sourcesFailed(`${job}: nothing read from ${source}`, failures);
    throw new Error(`${job}: nothing parsed from ${source}`);
  }
  const prune = (options: { allowShrink: boolean; dryRun: boolean }): Promise<{ deleted: string[] }> =>
    ctx.runMutation(internal.ingest.pruneRecords, {
      recordType,
      ...(groups && { groups }),
      keep: records.map(({ ageCategory, gender, weightClass }) => ({ ageCategory, gender, weightClass })),
      ...options,
    });
  if (dryRun) return { records, failedSections, ...NOTHING_WRITTEN, ...(keepsStale ? { deleted: [] } : await previewPrune(prune, allowShrink)) };

  const upsert = (): Promise<RowOutcome[]> => ctx.runMutation(internal.ingest.upsertRecords, { allowShrink, rows: records.map((record) => recordRow({ recordType }, record)) });
  const store = async (): Promise<SyncCounts> => {
    if (keepsStale) return { ...tally(await upsert()), deleted: [] };
    const { written, deleted } = await writeThenPrune(prune, allowShrink, upsert);
    return { ...tally(written), deleted };
  };
  const stored = await store().catch((error: unknown) => {
    throw sourcesFailed(`${job}: nothing stored`, [...failures, { source: 'sync', error: errorMessage(error) }]);
  });
  console.log(syncSummary(job, `${records.length} parsed`, stored));
  if (failures.length) {
    throw sourcesFailed(keepsStale ? `${job}: sections not read, stale classes not pruned` : `${job}: sections not read, the rest was stored`, failures);
  }
  return { records, failedSections, ...stored };
}
