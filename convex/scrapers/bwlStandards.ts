'use node';

import * as Effect from 'effect/Effect';
import { v } from 'convex/values';
import { internalAction, type ActionCtx } from '../_generated/server';
import { fetchJson, fetchPdf, requested } from './lib/http';
import { pdfLines } from './lib/pdf';
import type { SyncOptions } from './lib/prune';
import { BWL_STANDARDS_MEDIA_API, latestStandardsPdf, parseBwlStandards, type BwlStandard } from './parse/bwlStandards';
import { storeFederationStandards } from './lib/federationStandards';
import type { SyncCounts } from './lib/recordRows';
import { decoding, parsing, runScraper, SourceUnreadable } from './lib/sourceError';

const FEDERATION = 'BWL';

type RunResult = SyncCounts & { pdfUrl: string; standards: BwlStandard[] };

const syncBwlStandards = Effect.fnUntraced(function* (ctx: ActionCtx, { dryRun, allowShrink }: SyncOptions) {
  const media = yield* requested(() => fetchJson(BWL_STANDARDS_MEDIA_API));
  const pdfUrl = yield* parsing(() => latestStandardsPdf(media));
  if (!pdfUrl) return yield* new SourceUnreadable({ message: 'bwl-standards: the media library has no minimum qualification standards PDF naming a year' });
  const bytes = yield* requested(() => fetchPdf(pdfUrl));
  const lines = yield* decoding(() => pdfLines(bytes));
  const standards = yield* parsing(() => parseBwlStandards(lines));
  if (standards.length === 0) return yield* new SourceUnreadable({ message: `bwl-standards: nothing parsed from ${pdfUrl}` });
  return { pdfUrl, standards, ...(yield* storeFederationStandards(ctx, { job: 'bwl-standards', federation: FEDERATION, read: `parsed from ${pdfUrl}`, standards, dryRun, allowShrink })) };
});

export const run = internalAction({
  args: { dryRun: v.optional(v.boolean()), allowShrink: v.optional(v.boolean()) },
  handler: async (ctx, options): Promise<RunResult> => await runScraper(syncBwlStandards(ctx, options)),
});
