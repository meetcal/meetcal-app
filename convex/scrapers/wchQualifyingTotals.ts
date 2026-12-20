'use node';

import { v } from 'convex/values';
import { internalAction } from '../_generated/server';
import { internal } from '../_generated/api';
import { meetLocalDate } from '../lib/meetData';
import { WCH_FEDERATION } from '../lib/wch';
import { fetchBytes, fetchJson } from './lib/http';
import { readWorkbook } from './lib/xlsxRead';
import { championshipsYear, nationalStandardsFiles, parseNationalStandards, WCH_NATIONAL_STANDARDS_MEDIA_API, type QualifyingTotalSet } from './parse/wchQualifyingTotals';

const WCH_TIME_ZONE = 'America/Toronto';

type Counts = { inserted: number; updated: number; deleted: number; unchanged: number };

type RunResult = { year: number; fileUrl: string | null; sets: QualifyingTotalSet[]; written: (Counts & { eventName: string })[] };

export const run = internalAction({
  args: { dryRun: v.optional(v.boolean()) },
  handler: async (ctx, { dryRun }): Promise<RunResult> => {
    const year = championshipsYear(meetLocalDate(Date.now(), WCH_TIME_ZONE));
    const file = nationalStandardsFiles(await fetchJson(WCH_NATIONAL_STANDARDS_MEDIA_API)).find((candidate) => candidate.year === year);
    if (file === undefined) {
      console.log(`wch-qualifying-totals: no ${year} national standards file in the media library, nothing loaded`);
      return { year, fileUrl: null, sets: [], written: [] };
    }
    const sets = parseNationalStandards(readWorkbook(await fetchBytes(file.url)));
    const stray = sets.filter((set) => set.year !== year);
    if (stray.length) throw new Error(`wch-qualifying-totals: ${file.url} is named for ${year} but holds ${stray.map((set) => set.eventName).join(', ')}`);
    if (dryRun) return { year, fileUrl: file.url, sets, written: [] };

    const written: RunResult['written'] = [];
    for (const set of sets) {
      const counts: Counts = await ctx.runMutation(internal.ingest.replaceQualifyingTotalSet, { eventName: set.eventName, federation: WCH_FEDERATION, rows: set.rows });
      written.push({ eventName: set.eventName, ...counts });
    }
    console.log(
      `wch-qualifying-totals: ${file.url}: ${written.map((w) => `${w.eventName} ${w.inserted} inserted, ${w.updated} updated, ${w.deleted} deleted, ${w.unchanged} unchanged`).join('; ')}`,
    );
    return { year, fileUrl: file.url, sets, written };
  },
});
