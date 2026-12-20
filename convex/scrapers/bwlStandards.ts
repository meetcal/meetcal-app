'use node';

import { v } from 'convex/values';
import { internalAction } from '../_generated/server';
import { fetchJson, fetchPdf } from './lib/http';
import { pdfLines } from './lib/pdf';
import { BWL_STANDARDS_MEDIA_API, latestStandardsPdf, parseBwlStandards, type BwlStandard } from './parse/bwlStandards';
import { storeFederationStandards } from './lib/federationStandards';

const FEDERATION = 'BWL';

type RunResult = { pdfUrl: string; standards: BwlStandard[]; inserted: number; updated: number; deleted: string[]; pruneRefused?: string };

export const run = internalAction({
  args: { dryRun: v.optional(v.boolean()), allowShrink: v.optional(v.boolean()) },
  handler: async (ctx, { dryRun, allowShrink }): Promise<RunResult> => {
    const pdfUrl = latestStandardsPdf(await fetchJson(BWL_STANDARDS_MEDIA_API));
    if (!pdfUrl) throw new Error('bwl-standards: the media library has no minimum qualification standards PDF naming a year');
    const standards = parseBwlStandards(await pdfLines(await fetchPdf(pdfUrl)));
    if (standards.length === 0) throw new Error(`bwl-standards: nothing parsed from ${pdfUrl}`);
    const stored = await storeFederationStandards(ctx, FEDERATION, standards, { dryRun: dryRun ?? false, allowShrink: allowShrink ?? false });
    if (!dryRun) {
      const { inserted, updated, deleted } = stored;
      console.log(`bwl-standards: ${standards.length} parsed from ${pdfUrl}, ${inserted} inserted, ${updated} updated, ${deleted.length} deleted${deleted.length ? ` (${deleted.join(', ')})` : ''}`);
    }
    return { pdfUrl, standards, ...stored };
  },
});
