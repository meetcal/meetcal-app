'use node';

import { v } from 'convex/values';
import { internalAction, type ActionCtx } from '../_generated/server';
import { internal } from '../_generated/api';
import { meetLocalDate } from '../lib/meetData';
import { WCH_FEDERATION } from '../lib/wch';
import { fetchBytes, fetchJson, fetchPdf, fetchText } from './lib/http';
import { pdfLines, pdfRunLines } from './lib/pdf';
import { readWorkbook } from './lib/xlsxRead';
import {
  championshipsYear,
  checkNationalSets,
  nationalStandardsFiles,
  parseNationalStandards,
  WCH_NATIONAL_STANDARDS_MEDIA_API,
  type QualifyingTotalSet,
} from './parse/wchQualifyingTotals';
import { nationalMarkerSets, WCH_2027_MARKERS } from './parse/wchStandards';
import { mastersChampionshipUrl, mastersTotalsUrl, parseMastersTotals, WCHM_HOME } from './parse/wchMastersTotals';

const WCH_TIME_ZONE = 'America/Toronto';

type Counts = { inserted: number; updated: number; deleted: number; unchanged: number };

type RunResult = { year: number; fileUrl: string | null; markerUrls?: readonly string[]; sets: QualifyingTotalSet[]; written: (Counts & { eventName: string })[] };

const currentYear = () => championshipsYear(meetLocalDate(Date.now(), WCH_TIME_ZONE));

async function storeTotals(ctx: ActionCtx, result: RunResult, dryRun?: boolean): Promise<RunResult> {
  if (dryRun) return result;
  for (const set of result.sets) {
    const counts: Counts = await ctx.runMutation(internal.ingest.replaceQualifyingTotalSet, {
      eventName: set.eventName,
      federation: WCH_FEDERATION,
      rows: set.rows,
      ...(result.markerUrls ? { onlyIfAbsent: true } : {}),
    });
    result.written.push({ eventName: set.eventName, ...counts });
  }
  console.log(
    `wch-qualifying-totals: ${result.fileUrl ?? result.markerUrls?.join(', ')}: ${result.written.map((w) => `${w.eventName} ${w.inserted} inserted, ${w.updated} updated, ${w.deleted} deleted, ${w.unchanged} unchanged`).join('; ')}`,
  );
  return result;
}

export const run = internalAction({
  args: { dryRun: v.optional(v.boolean()) },
  handler: async (ctx, { dryRun }): Promise<RunResult> => {
    const year = currentYear();
    const file = nationalStandardsFiles(await fetchJson(WCH_NATIONAL_STANDARDS_MEDIA_API)).find((candidate) => candidate.year === year);
    if (file === undefined) {
      if (year === 2027) {
        const pages = [];
        for (const url of WCH_2027_MARKERS) pages.push(await pdfRunLines(await fetchPdf(url)));
        const sets = nationalMarkerSets(pages);
        checkNationalSets(sets);
        return await storeTotals(ctx, { year, fileUrl: null, markerUrls: WCH_2027_MARKERS, sets, written: [] }, dryRun);
      }
      console.log(`wch-qualifying-totals: no ${year} national standards file in the media library, nothing loaded`);
      return { year, fileUrl: null, sets: [], written: [] };
    }
    const sets = parseNationalStandards(readWorkbook(await fetchBytes(file.url)));
    const stray = sets.filter((set) => set.year !== year);
    if (stray.length) throw new Error(`wch-qualifying-totals: ${file.url} is named for ${year} but holds ${stray.map((set) => set.eventName).join(', ')}`);
    checkNationalSets(sets);
    return await storeTotals(ctx, { year, fileUrl: file.url, sets, written: [] }, dryRun);
  },
});

export const masters = internalAction({
  args: { dryRun: v.optional(v.boolean()) },
  handler: async (ctx, { dryRun }): Promise<RunResult> => {
    const year = currentYear();
    const event = mastersChampionshipUrl(await fetchText(WCHM_HOME), year);
    const fileUrl = event && mastersTotalsUrl(await fetchText(event), event);
    if (!fileUrl) {
      console.log(`wch-masters-totals: no ${year} Canadian Masters qualifying totals published`);
      return { year, fileUrl: null, sets: [], written: [] };
    }
    const set = parseMastersTotals(await pdfLines(await fetchPdf(fileUrl)), year);
    return await storeTotals(ctx, { year, fileUrl, sets: [set], written: [] }, dryRun);
  },
});
