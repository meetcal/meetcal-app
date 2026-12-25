'use node';

import { v } from 'convex/values';
import { internalAction } from '../_generated/server';
import { fetchBytes, fetchText } from './lib/http';
import { currentStandards, findStandardsPdfUrl, parseStandards, type Standard } from './parse/standards';
import { pdfLines } from './lib/pdf';
import { storeFederationStandards } from './lib/federationStandards';
import type { SyncCounts } from './lib/recordRows';

const PAGE_URL = 'https://www.usaweightlifting.org/resources/athlete-information-and-programs/selection-procedures';

type RunResult = SyncCounts & { pdfUrl: string; standards: Standard[] };

export function usawToday(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Denver', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

export const run = internalAction({
  args: { dryRun: v.optional(v.boolean()), allowShrink: v.optional(v.boolean()) },
  handler: async (ctx, { dryRun, allowShrink }): Promise<RunResult> => {
    const pdfUrl = findStandardsPdfUrl(await fetchText(PAGE_URL), PAGE_URL);
    if (!pdfUrl) throw new Error('standards: no standards PDF link on the selection procedures page');
    const parsed = parseStandards(await pdfLines(await fetchBytes(pdfUrl)));
    if (parsed.length === 0) throw new Error(`standards: nothing parsed from ${pdfUrl}`);
    const standards = currentStandards(parsed, usawToday(new Date()));
    if (standards.length === 0) throw new Error(`standards: none of the ${parsed.length} parsed from ${pdfUrl} is in force today`);
    return { pdfUrl, standards, ...(await storeFederationStandards(ctx, { job: 'standards', federation: 'USAW', read: 'in force', standards, dryRun, allowShrink })) };
  },
});
