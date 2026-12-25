import type { Doc } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { MEETS_MAX, readAll } from './boundedRead';
import { isoDateOf } from './dates';
import { DEFAULT_FEDERATION, federationOfRow } from './federations';
import { meetByName, oldestMeet } from './meetData';
import { isAnotherEvent } from './meetStatus';

export const ENTRIES_PAGE = /\/public\/events\/(\d+)\/entries\/(\d+)/;

export function entriesPage(pageUrl: string): { event: string; stage: string } {
  const match = ENTRIES_PAGE.exec(pageUrl);
  if (!match) throw new Error(`not a Sport80 entries page: ${pageUrl}`);
  return { event: match[1] ?? '', stage: match[2] ?? '' };
}

export function entriesEventId(pageUrl: string): string {
  return entriesPage(pageUrl).event;
}

export async function meetOfSource(ctx: QueryCtx, sourceId: string, federation: string = DEFAULT_FEDERATION): Promise<Doc<'meets'> | null> {
  const rows = await readAll(
    ctx.db
      .query('meets')
      .withIndex('by_source_id', (q) => q.eq('sourceId', sourceId)),
    MEETS_MAX,
    'meets',
  );
  return oldestMeet(rows.filter((meet) => federationOfRow(meet.federation) === federation));
}

export const isFinishedNamesake = ({ status, bySource }: { status: string; bySource: boolean }): boolean => status === 'completed' && !bySource;

export async function meetOfEntries(ctx: QueryCtx, { sourceId, title }: { sourceId: string; title: string }): Promise<{ meet: Doc<'meets'>; bySource: boolean } | null> {
  const bySource = await meetOfSource(ctx, sourceId);
  if (bySource) return { meet: bySource, bySource: true };
  const named = await meetByName(ctx, title);
  if (!named || isAnotherEvent(named, { name: title, sourceId, startDate: isoDateOf(Date.now()) })) return null;
  return { meet: named, bySource: false };
}
