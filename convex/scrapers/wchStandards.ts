'use node';

import { v } from 'convex/values';
import { internalAction } from '../_generated/server';
import { WCH_FEDERATION } from '../lib/wch';
import { fetchPdf, fetchText } from './lib/http';
import { pdfRunLines } from './lib/pdf';
import { markerPdfUrls, parseWchMarkers, WCH_STANDARDS_PAGE, type WchStandard } from './parse/wchStandards';
import { storeFederationStandards } from './lib/federationStandards';

type RunResult = { pdfUrls: string[]; standards: WchStandard[]; inserted: number; updated: number; deleted: string[]; pruneRefused?: string };

async function readMarkers(pdfUrls: readonly string[]): Promise<WchStandard[]> {
  const standards: WchStandard[] = [];
  for (const url of pdfUrls) standards.push(...parseWchMarkers(await pdfRunLines(await fetchPdf(url))));
  const genders = [...new Set(standards.map((s) => s.gender))].sort();
  if (genders.join(',') !== 'Men,Women') throw new Error(`wch-standards: the marker PDFs (${pdfUrls.join(', ')}) hold ${genders.join(' and ') || 'no'} tables, not one for men and one for women`);
  return standards;
}

export const run = internalAction({
  args: { dryRun: v.optional(v.boolean()), allowShrink: v.optional(v.boolean()) },
  handler: async (ctx, { dryRun, allowShrink }): Promise<RunResult> => {
    const pdfUrls = markerPdfUrls(await fetchText(WCH_STANDARDS_PAGE), WCH_STANDARDS_PAGE);
    if (pdfUrls.length !== 2) throw new Error(`wch-standards: the qualifying standards page links ${pdfUrls.length} marker PDFs of its newest year, not 2 (${pdfUrls.join(', ')})`);
    const standards = await readMarkers(pdfUrls);
    const stored = await storeFederationStandards(ctx, WCH_FEDERATION, standards, { dryRun: dryRun ?? false, allowShrink: allowShrink ?? false });
    if (!dryRun) {
      const { inserted, updated, deleted } = stored;
      console.log(`wch-standards: ${standards.length} parsed from ${pdfUrls.join(', ')}, ${inserted} inserted, ${updated} updated, ${deleted.length} deleted${deleted.length ? ` (${deleted.join(', ')})` : ''}`);
    }
    return { pdfUrls, standards, ...stored };
  },
});
