'use node';

import * as Effect from 'effect/Effect';
import { v } from 'convex/values';
import { internalAction, type ActionCtx } from '../_generated/server';
import { internal } from '../_generated/api';
import { meetLocalDate } from '../lib/meetData';
import { WCH_FEDERATION } from '../lib/wch';
import { fetchBytes, fetchJson, fetchPdf, fetchText, requested } from './lib/http';
import { pdfLines, pdfRunLines } from './lib/pdf';
import { decoding, parsing, runScraper, SourceUnreadable, storing } from './lib/sourceError';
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
import { mastersChampionshipUrl, mastersTotalsUrl, parseMastersTotals } from './parse/wchMastersTotals';
import { WCHM_HOME } from './parse/wchmHome';

const WCH_TIME_ZONE = 'America/Toronto';

type Counts = { inserted: number; updated: number; deleted: number; unchanged: number };

type RunResult = { year: number; fileUrl: string | null; markerUrls?: readonly string[]; sets: QualifyingTotalSet[]; written: (Counts & { eventName: string })[] };

const currentYear = () => championshipsYear(meetLocalDate(Date.now(), WCH_TIME_ZONE));

const storeTotals = Effect.fnUntraced(function* (ctx: ActionCtx, result: RunResult, dryRun?: boolean) {
  if (dryRun) return result;
  for (const set of result.sets) {
    const counts = yield* storing(
      (): Promise<Counts> =>
        ctx.runMutation(internal.ingest.replaceQualifyingTotalSet, {
          eventName: set.eventName,
          federation: WCH_FEDERATION,
          rows: set.rows,
          ...(result.markerUrls ? { onlyIfAbsent: true } : {}),
        }),
    );
    result.written.push({ eventName: set.eventName, ...counts });
  }
  console.log(
    `wch-qualifying-totals: ${result.fileUrl ?? result.markerUrls?.join(', ')}: ${result.written.map((w) => `${w.eventName} ${w.inserted} inserted, ${w.updated} updated, ${w.deleted} deleted, ${w.unchanged} unchanged`).join('; ')}`,
  );
  return result;
});

const checkedMarkerSets = Effect.gen(function* () {
  const pages: Awaited<ReturnType<typeof pdfRunLines>>[] = [];
  for (const url of WCH_2027_MARKERS) {
    const bytes = yield* requested(() => fetchPdf(url));
    pages.push(yield* decoding(() => pdfRunLines(bytes)));
  }
  const sets = yield* parsing(() => nationalMarkerSets(pages));
  yield* parsing(() => checkNationalSets(sets));
  return sets;
});

const syncNationalTotals = Effect.fnUntraced(function* (ctx: ActionCtx, dryRun: boolean | undefined) {
  const year = currentYear();
  const media = yield* requested(() => fetchJson(WCH_NATIONAL_STANDARDS_MEDIA_API));
  const files = yield* parsing(() => nationalStandardsFiles(media));
  const file = files.find((candidate) => candidate.year === year);
  if (file === undefined) {
    if (year === 2027) {
      const sets = yield* checkedMarkerSets;
      return yield* storeTotals(ctx, { year, fileUrl: null, markerUrls: WCH_2027_MARKERS, sets, written: [] }, dryRun);
    }
    console.log(`wch-qualifying-totals: no ${year} national standards file in the media library, nothing loaded`);
    return { year, fileUrl: null, sets: [], written: [] };
  }
  const bytes = yield* requested(() => fetchBytes(file.url));
  const sets = yield* parsing(() => parseNationalStandards(readWorkbook(bytes)));
  const stray = sets.filter((set) => set.year !== year);
  if (stray.length) {
    return yield* new SourceUnreadable({ message: `wch-qualifying-totals: ${file.url} is named for ${year} but holds ${stray.map((set) => set.eventName).join(', ')}` });
  }
  yield* parsing(() => checkNationalSets(sets));
  return yield* storeTotals(ctx, { year, fileUrl: file.url, sets, written: [] }, dryRun);
});

const mastersTotalsFile = Effect.fnUntraced(function* (event: string) {
  const page = yield* requested(() => fetchText(event));
  return yield* parsing(() => mastersTotalsUrl(page, event));
});

const syncMastersTotals = Effect.fnUntraced(function* (ctx: ActionCtx, dryRun: boolean | undefined) {
  const year = currentYear();
  const home = yield* requested(() => fetchText(WCHM_HOME));
  const event = yield* parsing(() => mastersChampionshipUrl(home, year));
  const fileUrl = event ? yield* mastersTotalsFile(event) : undefined;
  if (!fileUrl) {
    console.log(`wch-masters-totals: no ${year} Canadian Masters qualifying totals published`);
    return { year, fileUrl: null, sets: [], written: [] };
  }
  const bytes = yield* requested(() => fetchPdf(fileUrl));
  const lines = yield* decoding(() => pdfLines(bytes));
  const set = yield* parsing(() => parseMastersTotals(lines, year));
  return yield* storeTotals(ctx, { year, fileUrl, sets: [set], written: [] }, dryRun);
});

export const run = internalAction({
  args: { dryRun: v.optional(v.boolean()) },
  handler: async (ctx, { dryRun }): Promise<RunResult> => await runScraper(syncNationalTotals(ctx, dryRun)),
});

export const masters = internalAction({
  args: { dryRun: v.optional(v.boolean()) },
  handler: async (ctx, { dryRun }): Promise<RunResult> => await runScraper(syncMastersTotals(ctx, dryRun)),
});
