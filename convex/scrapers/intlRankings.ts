'use node';

import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';
import { v } from 'convex/values';
import { internalAction, type ActionCtx } from '../_generated/server';
import { internal } from '../_generated/api';
import { fetchBytes, fetchText, requested, SLOW_SITE_TIMEOUT_MS } from './lib/http';
import { pdfLines } from './lib/pdf';
import { NOT_REACHED, runBudget } from './lib/budget';
import { decoding, parsing, runScraper, SourceUnreadable, storing } from './lib/sourceError';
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

type GroupCounts = Omit<GroupResult, 'meet' | 'gender' | 'ageCategory' | 'pruned'>;
type DeletedGroups = { deletedGroups: { meet: string; gender: string; ageCategory: string; deleted: number }[] };

const readPdf = Effect.fnUntraced(function* (title: string, url: string) {
  const bytes = yield* requested((signal) => fetchBytes(url, { timeoutMs: SLOW_SITE_TIMEOUT_MS, signal }));
  const pages = yield* decoding(() => pdfLines(bytes));
  return yield* parsing((): ParsedPdf => {
    const lines = pages.flat();
    const info = parseMeetInfo(lines, title, url);
    return { title, url, info, rankings: parseRankingsTable(lines, info) };
  });
});

const syncIntlRankings = Effect.fnUntraced(function* (ctx: ActionCtx, { dryRun, allowShrink }: { dryRun?: boolean; allowShrink?: boolean }) {
  const pdfs: ParsedPdf[] = [];
  const failures: SourceFailure[] = [];
  const budget = runBudget();
  const page = yield* requested(() => fetchText(RANKINGS_PAGE_URL, { timeoutMs: SLOW_SITE_TIMEOUT_MS }));
  const listed = yield* parsing(() => discoverRankingPdfs(page));
  if (listed.length === 0) return yield* new SourceUnreadable({ message: 'intl rankings: no PDFs on the standings page' });
  for (const { title, url } of listed) {
    if (budget.spent()) {
      failures.push({ source: title, error: NOT_REACHED, notReached: true });
      continue;
    }
    const pdf = yield* Effect.result(budget.beforeHardStop(readPdf(title, url)));
    if (Result.isSuccess(pdf)) pdfs.push(pdf.success);
    else failures.push({ source: title, error: `${url}: ${pdf.failure.message}` });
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
    const rankings = pdf.rankings.map((r) => ({
      ranking: r.ranking,
      name: r.name,
      weightClass: r.weight_class,
      total: r.total ?? undefined,
      percentA: r.percent_a ?? undefined,
    }));
    const stored = yield* Effect.result(
      storing((): Promise<GroupCounts> => ctx.runMutation(internal.ingest.replaceIntlRankingsGroup, { meet, gender, ageCategory, rankings })),
    );
    if (Result.isSuccess(stored)) groups.push({ meet, gender, ageCategory, ...stored.success, pruned: false });
    else failures.push({ source: pdf.title, error: `${pdf.url}: not stored: ${stored.failure.message}` });
  }
  if (failures.length === 0 && groups.length > 0) {
    const { deletedGroups } = yield* storing(
      (): Promise<DeletedGroups> =>
        ctx.runMutation(internal.ingest.deleteMissingIntlRankingGroups, {
          groups: groups.map(({ meet, gender, ageCategory }) => ({ meet, gender, ageCategory })),
          allowShrink: allowShrink ?? false,
        }),
    ).pipe(Effect.mapError((error) => sourcesFailed('intl rankings: stale groups not pruned', [{ source: 'prune', error: error.message }])));
    for (const g of deletedGroups) groups.push({ ...g, inserted: 0, updated: 0, unchanged: 0, pruned: true });
  }
  if (failures.length) {
    return yield* Effect.fail(sourcesFailed(`intl rankings: ${failures.length} PDF(s) not stored, stale groups not pruned`, failures));
  }
  return { pdfs, groups, failed: failed() };
});

export const run = internalAction({
  args: { dryRun: v.optional(v.boolean()), allowShrink: v.optional(v.boolean()) },
  handler: async (ctx, options): Promise<RunResult> => await runScraper(syncIntlRankings(ctx, options)),
});
