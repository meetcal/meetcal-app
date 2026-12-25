import { scheduleRefresh } from '../views/shared';
import { type MutationCtx } from '../_generated/server';
import { mapInBatches } from '../lib/concurrency';
import { earliestSince } from '../lib/viewKeys';
import { bumpVersion, type SourceTable } from '../lib/views';

export type WriteHint = { kind: string; key: string; since?: string };

const WRITE_HINT_BATCH = 32;

export async function recordWrite(ctx: MutationCtx, table: SourceTable, hints: WriteHint[]): Promise<void> {
  await bumpVersion(ctx, table);
  const unique = new Map<string, WriteHint>();
  const linked = table === 'lifting_results' ? await linkedMeetHints(ctx, hints) : [];
  for (const hint of [...hints, ...linked]) {
    const id = `${hint.kind}\u0000${hint.key}`;
    const seen = unique.get(id);
    unique.set(id, seen ? { ...hint, since: earliestSince(seen.since, hint.since) } : hint);
  }
  await mapInBatches([...unique.values()], WRITE_HINT_BATCH, async (hint) => {
    const existing = await ctx.db
      .query('view_hints')
      .withIndex('by_kind_key', (q) => q.eq('kind', hint.kind).eq('key', hint.key))
      .first();
    const updatedAt = Date.now();
    if (existing) await ctx.db.patch(existing._id, { seq: (existing.seq ?? 0) + 1, updatedAt, since: earliestSince(existing.since, hint.since) });
    else await ctx.db.insert('view_hints', { ...hint, seq: 0, updatedAt });
  });
  await scheduleRefresh(ctx);
}

const LINK_LOOKUP_BATCH = 250;

async function linkedMeetHints(ctx: MutationCtx, hints: readonly WriteHint[]): Promise<WriteHint[]> {
  const titles = [...new Set(hints.filter((hint) => hint.kind === 'meet').map((hint) => hint.key))];
  const links = await mapInBatches(titles, LINK_LOOKUP_BATCH, (title) =>
    ctx.db
      .query('meet_result_titles')
      .withIndex('by_title', (q) => q.eq('title', title))
      .first(),
  );
  return links.flatMap((link): WriteHint[] => (link ? [{ kind: 'meet', key: link.meet }] : []));
}
