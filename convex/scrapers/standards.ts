'use node';

import * as Effect from 'effect/Effect';
import { v } from 'convex/values';
import { internalAction, type ActionCtx } from '../_generated/server';
import { fetchBytes, fetchText, requested } from './lib/http';
import { currentStandards, findStandardsPdfUrl, parseStandards, type Standard } from './parse/standards';
import { pdfLines } from './lib/pdf';
import type { SyncOptions } from './lib/prune';
import { storeFederationStandards } from './lib/federationStandards';
import type { SyncCounts } from './lib/recordRows';
import { decoding, parsing, runScraper, SourceUnreadable } from './lib/sourceError';

const PAGE_URL = 'https://www.usaweightlifting.org/resources/athlete-information-and-programs/selection-procedures';

type RunResult = SyncCounts & { pdfUrl: string; standards: Standard[] };

export function usawToday(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Denver', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

const syncStandards = Effect.fnUntraced(function* (ctx: ActionCtx, { dryRun, allowShrink }: SyncOptions) {
  const page = yield* requested(() => fetchText(PAGE_URL));
  const pdfUrl = yield* parsing(() => findStandardsPdfUrl(page, PAGE_URL));
  if (!pdfUrl) return yield* new SourceUnreadable({ message: 'standards: no standards PDF link on the selection procedures page' });
  const bytes = yield* requested(() => fetchBytes(pdfUrl));
  const lines = yield* decoding(() => pdfLines(bytes));
  const parsed = yield* parsing(() => parseStandards(lines));
  if (parsed.length === 0) return yield* new SourceUnreadable({ message: `standards: nothing parsed from ${pdfUrl}` });
  const standards = yield* parsing(() => currentStandards(parsed, usawToday(new Date())));
  if (standards.length === 0) return yield* new SourceUnreadable({ message: `standards: none of the ${parsed.length} parsed from ${pdfUrl} is in force today` });
  return { pdfUrl, standards, ...(yield* storeFederationStandards(ctx, { job: 'standards', federation: 'USAW', read: 'in force', standards, dryRun, allowShrink })) };
});

export const run = internalAction({
  args: { dryRun: v.optional(v.boolean()), allowShrink: v.optional(v.boolean()) },
  handler: async (ctx, options): Promise<RunResult> => await runScraper(syncStandards(ctx, options)),
});
