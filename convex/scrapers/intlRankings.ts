'use node';

import { errorMessage } from '../lib/errors';

import { v } from 'convex/values';
import { internalAction } from '../_generated/server';
import { internal } from '../_generated/api';
import { fetchBytes, fetchText } from './lib/http';
import { pdfLines } from './lib/pdf';
import {
  discoverRankingPdfs,
  parseMeetInfo,
  parseRankingsTable,
  RANKINGS_PAGE_URL,
  type IntlRanking,
  type MeetInfo,
} from './parse/intlRankings';
import { sourcesFailed, type SourceFailure } from '../lib/cronAlerts';

type GroupResult = { meet: string; gender: string; ageCategory: string; inserted: number; updated: number; unchanged: number; deleted: number; pruned: boolean };
type ParsedPdf = { title: string; url: string; info: MeetInfo; rankings: IntlRanking[] };
type RunResult = { pdfs: ParsedPdf[]; groups: GroupResult[]; failed: string[] };

export const run = internalAction({
  args: { dryRun: v.optional(v.boolean()), allowShrink: v.optional(v.boolean()) },
  handler: async (ctx, { dryRun, allowShrink }): Promise<RunResult> => {
    const pdfs: ParsedPdf[] = [];
    const failures: SourceFailure[] = [];
    const listed = discoverRankingPdfs(await fetchText(RANKINGS_PAGE_URL, 60_000));
    if (listed.length === 0) throw new Error('intl rankings: no PDFs on the standings page');
    for (const { title, url } of listed) {
      try {
        const lines = (await pdfLines(await fetchBytes(url, 60_000))).flat();
        const info = parseMeetInfo(lines, title, url);
        pdfs.push({ title, url, info, rankings: parseRankingsTable(lines, info) });
      } catch (error) {
        failures.push({ source: title, error: `${url}: ${errorMessage(error)}` });
      }
    }
    const failed = () => failures.map(({ source, error }) => `${source}: ${error}`);
    if (dryRun) return { pdfs, groups: [], failed: failed() };

    const groups: GroupResult[] = [];
    for (const pdf of pdfs) {
      const { meet_name: meet, gender, age_category: ageCategory } = pdf.info;
      if (!pdf.rankings.length || !meet || !gender || !ageCategory) {
        failures.push({ source: pdf.title, error: `${pdf.rankings.length} rows; meet=${meet} gender=${gender} age=${ageCategory}` });
        continue;
      }
      try {
        const counts: Omit<GroupResult, 'meet' | 'gender' | 'ageCategory' | 'pruned'> = await ctx.runMutation(
          internal.ingest.replaceIntlRankingsGroup,
          {
            meet,
            gender,
            ageCategory,
            rankings: pdf.rankings.map((r) => ({
              ranking: r.ranking,
              name: r.name,
              weightClass: r.weight_class,
              total: r.total ?? undefined,
              percentA: r.percent_a ?? undefined,
            })),
          },
        );
        groups.push({ meet, gender, ageCategory, ...counts, pruned: false });
      } catch (error) {
        failures.push({ source: pdf.title, error: `${pdf.url}: not stored: ${errorMessage(error)}` });
      }
    }
    if (failures.length === 0 && groups.length > 0) {
      let pruned: { deletedGroups: { meet: string; gender: string; ageCategory: string; deleted: number }[] };
      try {
        pruned = await ctx.runMutation(internal.ingest.deleteMissingIntlRankingGroups, {
          groups: groups.map(({ meet, gender, ageCategory }) => ({ meet, gender, ageCategory })),
          allowShrink: allowShrink ?? false,
        });
      } catch (error) {
        throw sourcesFailed('intl rankings: stale groups not pruned', [{ source: 'prune', error: errorMessage(error) }]);
      }
      for (const g of pruned.deletedGroups) groups.push({ ...g, inserted: 0, updated: 0, unchanged: 0, pruned: true });
    }
    if (failures.length) {
      throw sourcesFailed(`intl rankings: ${failures.length} PDF(s) not stored, stale groups not pruned`, failures);
    }
    return { pdfs, groups, failed: failed() };
  },
});
