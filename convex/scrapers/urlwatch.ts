'use node';

import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';
import { itemAt } from '../lib/json';
import { v } from 'convex/values';
import { internalAction, type ActionCtx } from '../_generated/server';
import { internal } from '../_generated/api';
import { unifiedDiff } from './lib/diff';
import { sendEmail } from '../lib/email';
import { escapeHtml } from '../lib/escapeHtml';
import { requested, type RequestOptions } from './lib/http';
import { runBudget } from './lib/budget';
import { fetchPageText } from './lib/incompleteChain';
import { parsing, runScraper, SourceUnreadable, storing } from './lib/sourceError';
import { pageChange, pageText, reportDelivery, WATCHED_PAGES } from './parse/watchedPages';

type PageResult = { name: string; url: string; status: 'new' | 'unchanged' | 'changed' | 'error'; error?: string; diff?: string };

const MAX_DIFF = 60_000;
const RETRY_SHARE = 0.35;

function emailBody(results: PageResult[]): string {
  const sections = results.map((r) => {
    const heading = `<h3 style="margin:16px 0 4px">${escapeHtml(r.name)}${r.status === 'error' ? ' (error)' : ''}</h3><a href="${escapeHtml(r.url)}">${escapeHtml(r.url)}</a>`;
    if (r.status === 'error') return `${heading}<p>${escapeHtml(r.error ?? '')}</p>`;
    const diff = (r.diff ?? '').length > MAX_DIFF ? `${r.diff!.slice(0, MAX_DIFF)}\n… (diff truncated)` : (r.diff ?? '');
    const lines = diff
      .split('\n')
      .map((line) => {
        const colour = line.startsWith('+') ? '#1a7f37' : line.startsWith('-') ? '#cf222e' : line.startsWith('@@') ? '#6e7781' : '#24292f';
        return `<span style="color:${colour}">${escapeHtml(line)}</span>`;
      })
      .join('\n');
    return `${heading}<pre style="font-size:13px;background:#f6f8fa;padding:8px;white-space:pre-wrap">${lines}</pre>`;
  });
  return `<div style="font-family:-apple-system,Helvetica,Arial,sans-serif">${sections.join('')}</div>`;
}

const readPage = Effect.fnUntraced(function* (page: (typeof WATCHED_PAGES)[number], options: RequestOptions) {
  const html = yield* requested(() => fetchPageText(page.url, options));
  const text = yield* parsing(() => pageText(html, page.selector, page));
  if (!text) return yield* new SourceUnreadable({ message: `"${page.selector}" matched nothing` });
  return text;
});

class AddressMissing extends Data.TaggedError('AddressMissing')<{ message: string }> {
  override readonly name = 'Error';
}

const deliver = Effect.fnUntraced(function* (report: PageResult[]) {
  const delivery = reportDelivery({ URLWATCH_EMAIL: process.env.URLWATCH_EMAIL, ALERT_EMAIL: process.env.ALERT_EMAIL });
  if (delivery === 'fail') return yield* new AddressMissing({ message: 'urlwatch: URLWATCH_EMAIL is not set; not saving, so the changes are reported once it is' });
  const changed = report.filter((r) => r.status === 'changed').length;
  const subject = changed ? `urlwatch: ${report.map((r) => r.name.replace('USA Masters Weightlifting ', '')).join(', ')} changed` : `urlwatch: ${itemAt(report, 0).name} failed`;
  if (delivery === 'send') yield* requested(() => sendEmail(process.env.URLWATCH_EMAIL!, subject, emailBody(report)));
  else for (const r of report) console.warn(`${subject}: ${r.name} (${r.url}) ${r.status}${r.error ? `: ${r.error}` : ''}`);
});

const watchPages = Effect.fnUntraced(function* (ctx: ActionCtx, dryRun: boolean | undefined) {
  const results: PageResult[] = [];
  const saves: { url: string; text?: string; error?: string }[] = [];
  const report: PageResult[] = [];
  const budget = runBudget();
  for (const page of WATCHED_PAGES) {
    const previous = yield* storing(() => ctx.runQuery(internal.scrapers.watchedPageState.get, { url: page.url }));
    const read = yield* Effect.result(readPage(page, budget.spent(RETRY_SHARE) ? { retry: 'none' } : {}));
    if (Result.isFailure(read)) {
      const error = read.failure.message;
      const result: PageResult = { name: page.name, url: page.url, status: 'error', error };
      results.push(result);
      if (!previous?.error) report.push(result);
      saves.push({ url: page.url, error });
      continue;
    }
    const text = read.success;
    const status = pageChange(previous, text);
    const result: PageResult = { name: page.name, url: page.url, status };
    if (status === 'changed') {
      result.diff = unifiedDiff(previous!.text, text);
      report.push(result);
    }
    results.push(result);
    saves.push({ url: page.url, text });
  }
  if (dryRun) return results;
  if (report.length) yield* deliver(report);
  for (const save of saves) yield* storing(() => ctx.runMutation(internal.scrapers.watchedPageState.save, save));
  return results;
});

export const run = internalAction({
  args: { dryRun: v.optional(v.boolean()) },
  handler: async (ctx, { dryRun }): Promise<PageResult[]> => await runScraper(watchPages(ctx, dryRun)),
});
