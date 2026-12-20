import { v } from 'convex/values';
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from '../_generated/server';
import type { Doc } from '../_generated/dataModel';
import { readAll } from '../lib/boundedRead';
import { exceedsShrink } from '../lib/shrinkGuard';
import { enoughMatched, MATCH_SAMPLE, MAX_FILE_ATTEMPTS, type MatchSample } from '../scrapers/parse/wchResults';
import { WCH_FEDERATION } from '../lib/wch';
import { wchResultFileStatus } from '../schema';
import { deleteResultRows, eventResultsByKey, resultKey } from './results';

export const WCH_FILES_OF_ONE_KEY_MAX = 50;
export const WCH_LEDGER_LOOKUP_MAX = 500;

const WCH_PRUNE_LIMIT = { share: 0.1, min: 5 };

const fileResult = v.object({ name: v.string(), age: v.string() });

async function ledgerEntry(ctx: QueryCtx, url: string): Promise<Doc<'wch_result_files'> | null> {
  return await ctx.db
    .query('wch_result_files')
    .withIndex('by_url', (q) => q.eq('url', url))
    .unique();
}

async function filesOfEvent(ctx: QueryCtx, eventId: string): Promise<Doc<'wch_result_files'>[]> {
  return await readAll(
    ctx.db.query('wch_result_files').withIndex('by_eventId', (q) => q.eq('eventId', eventId)),
    WCH_FILES_OF_ONE_KEY_MAX,
    'Weightlifting Canada result files of one event',
  );
}

export const wchResultFiles = internalQuery({
  args: { urls: v.array(v.string()) },
  handler: async (ctx, { urls }) => {
    if (urls.length > WCH_LEDGER_LOOKUP_MAX) throw new Error(`at most ${WCH_LEDGER_LOOKUP_MAX} urls a call, got ${urls.length}`);
    const entries = [];
    for (const url of urls) {
      const entry = await ledgerEntry(ctx, url);
      if (entry) entries.push({ url, status: entry.status, attempts: entry.attempts, date: entry.date, checkedAt: entry.checkedAt });
    }
    return entries;
  },
});

export const WCH_MATCH_ROWS_MAX = 500;

type KnownEvent = { eventId: string; meet: string; date: string };

async function eventOfLifters(ctx: QueryCtx, sample: readonly MatchSample[], from: string, to: string): Promise<KnownEvent | null> {
  const counts = new Map<string, { event: KnownEvent; matched: number }>();
  for (const lifter of sample) {
    const rows = await readAll(
      ctx.db.query('lifting_results').withIndex('by_nameKey_and_date', (q) => q.eq('nameKey', lifter.nameKey).gte('date', from).lte('date', to)),
      WCH_MATCH_ROWS_MAX,
      'results of one name in one window',
    );
    const events = new Set(rows.filter((row) => row.federation === WCH_FEDERATION && row.age === lifter.age && row.total === lifter.total).map((row) => row.eventId));
    for (const eventId of events) {
      const row = rows.find((candidate) => candidate.eventId === eventId);
      if (row === undefined) continue;
      const seen = counts.get(eventId) ?? { event: { eventId, meet: row.meet, date: row.date }, matched: 0 };
      counts.set(eventId, { ...seen, matched: seen.matched + 1 });
    }
  }
  const best = [...counts.values()].sort((a, b) => b.matched - a.matched || a.event.eventId.localeCompare(b.event.eventId))[0];
  return best !== undefined && enoughMatched(best.matched, sample.length) ? best.event : null;
}

async function eventOfSiblings(ctx: QueryCtx, url: string, eventId: string): Promise<KnownEvent | null> {
  const siblings = await filesOfEvent(ctx, eventId);
  const sibling = siblings.find((file) => file.url === url && file.status === 'stored') ?? siblings.find((file) => file.url !== url && file.status === 'stored');
  return sibling?.meet && sibling.date ? { eventId, meet: sibling.meet, date: sibling.date } : null;
}

type FileKey = { eventId: string; meet: string; name: string; age: string };

const keyOf = (key: FileKey) => JSON.stringify([key.eventId, resultKey(key)]);

function keysOf(file: Pick<Doc<'wch_result_files'>, 'eventId' | 'meet' | 'results' | 'status'>): FileKey[] {
  const { eventId, meet } = file;
  if (file.status === 'mirror' || eventId === null || meet === null) return [];
  return file.results.map((result) => ({ eventId, meet, ...result }));
}

async function heldElsewhere(ctx: QueryCtx, url: string, eventId: string): Promise<Set<string>> {
  const siblings = (await filesOfEvent(ctx, eventId)).filter((file) => file.url !== url);
  return new Set(siblings.flatMap(keysOf).map(keyOf));
}

type SettledKeys = Pick<Doc<'wch_result_files'>, 'url' | 'source' | 'eventId' | 'meet' | 'results' | 'status'>;

async function shrinkRefusal(ctx: QueryCtx, file: SettledKeys, previous: Doc<'wch_result_files'> | null): Promise<{ dropped: FileKey[]; refusal: string | null }> {
  const kept = new Set(keysOf(file).map(keyOf));
  const before = previous ? keysOf(previous) : [];
  const held = previous?.eventId ? await heldElsewhere(ctx, file.url, previous.eventId) : new Set<string>();
  const dropped = before.filter((key) => !kept.has(keyOf(key)) && !held.has(keyOf(key)));
  if (!exceedsShrink(dropped.length, before.length, WCH_PRUNE_LIMIT)) return { dropped, refusal: null };
  const names = `${dropped.slice(0, 10).map((key) => key.name).join(', ')}${dropped.length > 10 ? ', …' : ''}`;
  const override = JSON.stringify({ sources: [file.source], only: [file.url], allowShrink: true });
  return {
    dropped,
    refusal:
      `refusing to delete ${dropped.length} of the ${before.length} results ${file.url} stored before and no longer holds (${names}). ` +
      `If the file really dropped them: npx convex run scrapers/wchResults:run '${override}' (add --prod for production)`,
  };
}

export const wchFileContext = internalQuery({
  args: {
    url: v.string(),
    source: v.string(),
    contentHash: v.string(),
    identity: v.union(v.object({ eventId: v.string(), meet: v.string(), date: v.string() }), v.null()),
    results: v.array(fileResult),
    sample: v.array(v.object({ nameKey: v.string(), age: v.string(), total: v.number() })),
    window: v.union(v.object({ from: v.string(), to: v.string() }), v.null()),
  },
  handler: async (ctx, { url, source, contentHash, identity, results, sample, window }) => {
    if (sample.length > MATCH_SAMPLE) throw new Error(`at most ${MATCH_SAMPLE} lifters a match, got ${sample.length}`);
    const sameBytes = await readAll(
      ctx.db.query('wch_result_files').withIndex('by_contentHash', (q) => q.eq('contentHash', contentHash)),
      WCH_FILES_OF_ONE_KEY_MAX,
      'Weightlifting Canada result files with the same bytes',
    );
    const mirrorOf = sameBytes.find((file) => file.url !== url && file.status === 'stored')?.url ?? null;
    const matched = window === null ? null : await eventOfLifters(ctx, sample, window.from, window.to);
    const known = matched ?? (identity === null ? null : ((await eventOfSiblings(ctx, url, identity.eventId)) ?? identity));
    const event = mirrorOf === null ? known : null;
    const settled: SettledKeys =
      event === null
        ? { url, source, status: mirrorOf === null ? 'unreadable' : 'mirror', eventId: null, meet: null, results: [] }
        : { url, source, status: 'stored', eventId: event.eventId, meet: event.meet, results };
    const { refusal } = await shrinkRefusal(ctx, settled, await ledgerEntry(ctx, url));
    return { mirrorOf, event, refusal };
  },
});

async function deleteDropped(ctx: MutationCtx, dropped: readonly FileKey[]): Promise<number> {
  const byEvent = new Map<string, FileKey[]>();
  for (const key of dropped) byEvent.set(key.eventId, [...(byEvent.get(key.eventId) ?? []), key]);
  let deleted = 0;
  for (const [eventId, keys] of byEvent) {
    const stored = await eventResultsByKey(ctx, eventId);
    const rows = keys.flatMap((key) => (stored.get(resultKey(key)) ?? []).filter((row) => row.federation === WCH_FEDERATION));
    deleted += await deleteResultRows(ctx, rows);
  }
  return deleted;
}

const settledFile = v.object({
  url: v.string(),
  source: v.string(),
  status: wchResultFileStatus,
  eventId: v.union(v.string(), v.null()),
  meet: v.union(v.string(), v.null()),
  date: v.union(v.string(), v.null()),
  contentHash: v.union(v.string(), v.null()),
  results: v.array(fileResult),
  error: v.optional(v.string()),
});

export const settleWchResultFile = internalMutation({
  args: { file: settledFile, allowShrink: v.optional(v.boolean()) },
  handler: async (ctx, { file, allowShrink }): Promise<{ deleted: number; status: Doc<'wch_result_files'>['status'] }> => {
    const now = Date.now();
    const previous = await ledgerEntry(ctx, file.url);
    if (file.status === 'failed') {
      const attempts = (previous?.attempts ?? 0) + 1;
      const status = attempts >= MAX_FILE_ATTEMPTS ? 'unreadable' : 'failed';
      const failed = { status, attempts, error: file.error, checkedAt: now } as const;
      if (previous) await ctx.db.patch(previous._id, failed);
      else await ctx.db.insert('wch_result_files', { ...file, ...failed, results: [], firstSeenAt: now });
      return { deleted: 0, status };
    }
    const { dropped, refusal } = await shrinkRefusal(ctx, file, previous);
    if (!allowShrink && refusal !== null) throw new Error(refusal);
    const deleted = await deleteDropped(ctx, dropped);
    const settled = { ...file, attempts: 0, error: file.error, checkedAt: now };
    if (previous) await ctx.db.replace(previous._id, { ...settled, firstSeenAt: previous.firstSeenAt });
    else await ctx.db.insert('wch_result_files', { ...settled, firstSeenAt: now });
    return { deleted, status: file.status };
  },
});

export const WCH_FORGET_PAGE = 100;

export const wchResultFileUrls = internalQuery({
  args: {},
  handler: async (ctx): Promise<string[]> => (await ctx.db.query('wch_result_files').take(WCH_FORGET_PAGE)).map((file) => file.url),
});

export const forgetWchResultFile = internalMutation({
  args: { url: v.string() },
  handler: async (ctx, { url }): Promise<{ deleted: number }> => {
    const entry = await ledgerEntry(ctx, url);
    if (entry === null) return { deleted: 0 };
    const deleted = await deleteDropped(ctx, keysOf(entry));
    await ctx.db.delete(entry._id);
    return { deleted };
  },
});

export const deleteUnlistedWchResults = internalMutation({
  args: {},
  handler: async (ctx): Promise<{ deleted: number }> => {
    if ((await ctx.db.query('wch_result_files').first()) !== null) throw new Error('the ledger still lists files: forget them before deleting the WCH results none lists');
    const rows = await ctx.db
      .query('lifting_results')
      .withIndex('by_federation_age_and_date', (q) => q.eq('federation', WCH_FEDERATION))
      .take(WCH_FORGET_PAGE);
    return { deleted: await deleteResultRows(ctx, rows) };
  },
});
