import type { ActionCtx } from '../../_generated/server';
import { internal } from '../../_generated/api';
import { sourcesFailed, type SourceFailure } from '../../lib/cronAlerts';
import { previewPrune, writeThenPrune } from './prune';
import { recordRow, type RowOutcome as Outcome, tally, type ScrapedLifts } from './recordRows';

type ScrapedRecord = ScrapedLifts & { recordType: string; ageCategory: string; gender: string; weightClass: string };

export type RecordSyncResult<Scraped extends ScrapedRecord> = {
  records: Scraped[];
  inserted: number;
  updated: number;
  deleted: string[];
  failedSections: string[];
  pruneRefused?: string;
};

type RecordSync<Scraped extends ScrapedRecord> = {
  job: string;
  recordType: string;
  source: string;
  records: Scraped[];
  failures: SourceFailure[];
  dryRun: boolean | undefined;
  allowShrink: boolean | undefined;
  groups?: { ageCategory: string; gender: string }[];
};

export async function syncRecordType<Scraped extends ScrapedRecord>(
  ctx: Pick<ActionCtx, 'runMutation'>,
  { job, recordType, source, records, failures, dryRun, allowShrink, groups }: RecordSync<Scraped>,
): Promise<RecordSyncResult<Scraped>> {
  const failedSections = failures.map((failure) => failure.source);
  if (records.length === 0) {
    if (failures.length) throw sourcesFailed(`${job}: nothing read from ${source}`, failures);
    throw new Error(`${job}: nothing parsed from ${source}`);
  }
  const prune = (options: { allowShrink: boolean; dryRun: boolean }): Promise<{ deleted: string[] }> =>
    ctx.runMutation(internal.ingest.pruneRecords, {
      recordType,
      ...(groups && { groups }),
      keep: records.map((r) => ({ ageCategory: r.ageCategory, gender: r.gender, weightClass: r.weightClass })),
      ...options,
    });
  if (dryRun) {
    const preview = failures.length ? { deleted: [] } : await previewPrune(prune, allowShrink ?? false);
    return { records, inserted: 0, updated: 0, failedSections, ...preview };
  }

  const upsert = (): Promise<Outcome[]> =>
    ctx.runMutation(internal.ingest.upsertRecords, {
      allowShrink: allowShrink ?? false,
      rows: records.map((r) => recordRow({ recordType: r.recordType }, r)),
    });
  const log = (outcomes: Outcome[], deleted: string[]) => {
    const { inserted, updated } = tally(outcomes);
    console.log(`${job}: ${records.length} parsed, ${inserted} inserted, ${updated} updated, ${deleted.length} deleted${deleted.length ? ` (${deleted.join(', ')})` : ''}`);
    return { inserted, updated };
  };
  if (failures.length) {
    log(await upsert(), []);
    throw sourcesFailed(`${job}: sections not read, stale classes not pruned`, failures);
  }
  const { written, deleted } = await writeThenPrune(prune, allowShrink ?? false, upsert);
  return { records, ...log(written, deleted), deleted, failedSections };
}
