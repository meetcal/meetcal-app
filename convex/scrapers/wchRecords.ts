'use node';

import { v } from 'convex/values';
import { internalAction } from '../_generated/server';
import { fetchBytes, fetchJson, fetchText } from './lib/http';
import { readWorkbook } from './lib/xlsxRead';
import {
  WCH_RECORDS_MEDIA_API,
  WCH_RECORDS_PAGE,
  newestRecordsWorkbook,
  parseWchNationalRecords,
  recordsWorkbookLink,
  type ParsedWchRecords,
  type WchRecord,
} from './parse/wchRecords';
import { WCHM_RECORDS_PAGE, parseWchMastersRecords } from './parse/wchMastersRecords';
import { WCH_FEDERATION } from '../lib/wch';
import { errorMessage } from '../lib/errors';
import { syncRecordType, type RecordSyncResult } from './lib/recordSync';

const SOURCE_TIMEOUT_MS = 60_000;

async function recordsWorkbookUrl(): Promise<string> {
  return recordsWorkbookLink(await fetchText(WCH_RECORDS_PAGE, SOURCE_TIMEOUT_MS)) ?? newestRecordsWorkbook(await fetchJson(WCH_RECORDS_MEDIA_API, { timeoutMs: SOURCE_TIMEOUT_MS }));
}

async function readSource(source: string, read: () => Promise<ParsedWchRecords>): Promise<ParsedWchRecords> {
  try {
    return await read();
  } catch (error) {
    return { records: [], failures: [{ source, error: errorMessage(error) }] };
  }
}

export const run = internalAction({
  args: { dryRun: v.optional(v.boolean()), allowShrink: v.optional(v.boolean()) },
  handler: async (ctx, { dryRun, allowShrink }): Promise<RecordSyncResult<WchRecord>> => {
    const sources = [
      await readSource('national records', async () => parseWchNationalRecords(readWorkbook(await fetchBytes(await recordsWorkbookUrl(), SOURCE_TIMEOUT_MS)))),
      await readSource('masters records', async () => parseWchMastersRecords(await fetchText(WCHM_RECORDS_PAGE, SOURCE_TIMEOUT_MS))),
    ];
    return await syncRecordType(ctx, {
      job: 'wch-records',
      recordType: WCH_FEDERATION,
      source: 'the Canadian records',
      records: sources.flatMap((source) => source.records),
      failures: sources.flatMap((source) => source.failures),
      dryRun,
      allowShrink,
    });
  },
});
