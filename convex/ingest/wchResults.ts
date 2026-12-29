import { verifiedEdition } from '../lib/wchEditions';
import { MATCH_SAMPLE, MAX_FILE_ATTEMPTS, enoughMatched, narrowerCategory, type MatchSample } from '../lib/wchMatch';
import { v, type Infer } from 'convex/values';
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from '../_generated/server';
import type { Doc } from '../_generated/dataModel';
import { normalizeName } from '../lib/names';
import { isPlausibleResult } from '../lib/plausible';
import { isValidIsoDate } from '../lib/validation';
import { canadianRegion } from '../lib/wsoSources';
import { readAll } from '../lib/boundedRead';
import { exceedsShrink, RESULT_COLUMNS } from '../lib/shrinkGuard';
import { agreedWchWeight, contradictsWchBest, WCH_FEDERATION, WCH_ID_PREFIX, wchEventId, wchPerformanceKey } from '../lib/wch';
import { keepVerifiedLifts } from '../lib/wchMerge';
import { liftingResultsFields, wchResultFileStatus } from '../schema';
import type { WriteHint } from './hints';
import { deleteResultRows, eventResultsByKey, resultHints, resultKey, writeResults } from './results';
import { filesOfEvent, filesWithHash, storedEdition } from './wchFiles';
import { groupBy } from '../lib/groupBy';
import { sortedBySuppression } from '../lib/withheldResults';

export const WCH_LEDGER_LOOKUP_MAX = 500;

const WCH_RESULTS_PER_FILE = 500;
const WCH_PRUNE_LIMIT = { share: 0.1, min: 5 };

const fileResult = v.object({ name: v.string(), age: v.string() });

async function ledgerEntry(ctx: QueryCtx, url: string): Promise<Doc<'wch_result_files'> | null> {
  return await ctx.db
    .query('wch_result_files')
    .withIndex('by_url', (q) => q.eq('url', url))
    .unique();
}

export const wchResultFiles = internalQuery({
  args: { urls: v.array(v.string()) },
  handler: async (ctx, { urls }) => {
    if (urls.length > WCH_LEDGER_LOOKUP_MAX) throw new Error(`at most ${WCH_LEDGER_LOOKUP_MAX} urls a call, got ${urls.length}`);
    const entries = [];
    for (const url of urls) {
      const entry = await ledgerEntry(ctx, url);
      if (entry) entries.push({ url, status: entry.status, attempts: entry.attempts, date: entry.date, checkedAt: entry.checkedAt, final: entry.final });
    }
    return entries;
  },
});

export const finalWchFileWithHash = internalQuery({
  args: { contentHash: v.string() },
  handler: async (ctx, { contentHash }) => (await filesWithHash(ctx, contentHash)).find((file) => file.final)?.url ?? null,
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
      const row = rows.find((candidate) => candidate.eventId === eventId && candidate.federation === WCH_FEDERATION);
      if (row === undefined) continue;
      const seen = counts.get(eventId) ?? { event: { eventId, meet: row.meet, date: row.date }, matched: 0 };
      counts.set(eventId, { ...seen, matched: seen.matched + 1 });
    }
  }
  const [best, second] = [...counts.values()].sort((a, b) => b.matched - a.matched);
  return best !== undefined && best.matched !== second?.matched && enoughMatched(best.matched, sample.length) ? best.event : null;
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
  return new Set(siblings.flatMap(keysOf).map(resultKey));
}

type SettledKeys = Pick<Doc<'wch_result_files'>, 'url' | 'source' | 'eventId' | 'meet' | 'results' | 'status'>;

async function shrinkRefusal(ctx: QueryCtx, file: SettledKeys, previous: Doc<'wch_result_files'> | null) {
  const kept = new Set(keysOf(file).map(keyOf));
  const before = previous ? keysOf(previous) : [];
  const held = previous?.eventId ? await heldElsewhere(ctx, file.url, previous.eventId) : new Set<string>();
  const dropped = before.filter((key) => !kept.has(keyOf(key)) && !held.has(resultKey(key)));
  if (!exceedsShrink(dropped.length, before.length, WCH_PRUNE_LIMIT)) return { dropped, held, refusal: null };
  const names = `${dropped
    .slice(0, 10)
    .map((key) => key.name)
    .join(', ')}${dropped.length > 10 ? ', …' : ''}`;
  const override = JSON.stringify({ sources: [file.source], only: [file.url], allowShrink: true });
  return {
    dropped,
    held,
    refusal:
      `refusing to delete ${dropped.length} of the ${before.length} results ${file.url} stored before and no longer holds (${names}). ` +
      `If the file really dropped them: mise exec -- bunx convex run scrapers/wchResults:run '${override}' (add --prod for production)`,
  };
}

const approximate = (eventId: string) => /^wch-\d{4}0000-/.test(eventId);

async function datedMatch(ctx: QueryCtx, matched: KnownEvent | null, identity: KnownEvent | null, contentHash: string): Promise<KnownEvent | null> {
  const incoming = verifiedEdition(contentHash);
  if (incoming && (matched?.date !== incoming.date || matched.meet !== incoming.title)) return null;
  if (!matched || !approximate(matched.eventId) || matched.date === identity?.date) return matched;
  if (identity) return null;
  const files = await filesOfEvent(ctx, matched.eventId);
  const verified = files.some((file) => {
    if (file.status !== 'stored' || !file.contentHash || file.date !== matched.date || file.meet !== matched.meet) return false;
    const edition = verifiedEdition(file.contentHash);
    return edition?.date === matched.date && edition.title === matched.meet;
  });
  return verified ? matched : null;
}

function sharedEdition(previous: Doc<'wch_result_files'>, contentHash: string) {
  const edition = verifiedEdition(contentHash);
  return edition && previous.contentHash && verifiedEdition(previous.contentHash) === edition ? edition : null;
}

function retainedFileId(previous: Doc<'wch_result_files'> | null, incoming: { meet: string | null; date: string | null }) {
  return previous?.results.length && previous.meet === incoming.meet && previous.date === incoming.date && previous.eventId?.startsWith(WCH_ID_PREFIX)
    ? previous.eventId
    : null;
}

function verifiedCorrection(previous: Doc<'wch_result_files'> | null, contentHash: string, identity: KnownEvent | null): KnownEvent | null {
  if (!previous?.eventId || !identity) return null;
  const edition = verifiedEdition(contentHash);
  if (edition && (identity.date !== edition.date || identity.meet !== edition.title)) return null;
  if (retainedFileId(previous, identity)) return { ...identity, eventId: previous.eventId };
  if (previous.contentHash !== contentHash && !sharedEdition(previous, contentHash)) return null;
  if (!edition && !approximate(previous.eventId)) return null;
  return { ...identity, eventId: previous.eventId };
}

function replaysResults(previous: Doc<'wch_result_files'> | null, contentHash: string | null): boolean {
  if (!previous?.results.length || !contentHash) return false;
  if (previous.contentHash === contentHash) return true;
  const edition = sharedEdition(previous, contentHash);
  return !!edition && (previous.meet !== edition.title || previous.date !== edition.date);
}

export const wchFileContext = internalQuery({
  args: {
    url: v.string(),
    source: v.string(),
    contentHash: v.string(),
    preserve: v.optional(v.boolean()),
    identity: v.union(v.object({ eventId: v.string(), meet: v.string(), date: v.string() }), v.null()),
    results: v.array(fileResult),
    sample: v.array(v.object({ nameKey: v.string(), age: v.string(), total: v.number() })),
    window: v.union(v.object({ from: v.string(), to: v.string() }), v.null()),
  },
  handler: async (ctx, { url, source, contentHash, identity, results, sample, window, preserve }) => {
    if (sample.length > MATCH_SAMPLE) throw new Error(`at most ${MATCH_SAMPLE} lifters a match, got ${sample.length}`);
    const sameBytes = await filesWithHash(ctx, contentHash);
    const previous = await ledgerEntry(ctx, url);
    const replay = replaysResults(previous, contentHash);
    const sourceFile = await storedEdition(ctx, contentHash, identity, sameBytes);
    const correction = verifiedCorrection(sourceFile ?? previous, contentHash, identity);
    const correcting = sourceFile && correction && (sourceFile.meet !== correction.meet || sourceFile.date !== correction.date);
    const mirrorOf = replay || correcting ? null : (sameBytes.find((file) => file.url !== url && file.status === 'stored')?.url ?? null);
    const matched = window === null || mirrorOf || correction ? null : await eventOfLifters(ctx, sample, window.from, window.to);
    const known = correction ?? (await datedMatch(ctx, matched, identity, contentHash));
    const sibling = !known && !mirrorOf && identity && !verifiedEdition(contentHash) ? await eventOfSiblings(ctx, url, identity.eventId) : null;
    const event = mirrorOf === null ? (known ?? sibling ?? identity) : null;
    if (event === null) return { mirrorOf, event, refusal: null };
    if (replay || preserve) {
      const moving = previous?.eventId && previous.results.length && previous.eventId !== event.eventId;
      return { mirrorOf, event, refusal: moving ? 'backfill would move a stored file to another event' : null };
    }
    const settled: SettledKeys = { url, source, status: 'stored', eventId: event.eventId, meet: event.meet, results };
    const { refusal } = await shrinkRefusal(ctx, settled, previous);
    return { mirrorOf, event, refusal };
  },
});

async function deleteDropped(ctx: MutationCtx, dropped: readonly FileKey[]): Promise<number> {
  let deleted = 0;
  for (const [eventId, keys] of groupBy(dropped, (key) => key.eventId)) {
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

type SettledFile = Infer<typeof settledFile>;
const resultRow = v.object(liftingResultsFields);

function retainedKeys(previous: Doc<'wch_result_files'>, file: SettledFile): SettledFile {
  const held = new Set(file.results.map((row) => resultKey({ ...row, meet: '' })));
  const missing = previous.results.filter((row) => !held.has(resultKey({ ...row, meet: '' })));
  return { ...file, results: [...file.results, ...missing] };
}

async function correctEdition(ctx: MutationCtx, previous: Doc<'wch_result_files'>, file: SettledFile): Promise<WriteHint[]> {
  const { eventId, meet, date, contentHash } = file;
  if (!eventId || !meet || !date || !contentHash || (previous.date === date && previous.meet === meet)) return [];
  if (!verifiedCorrection(previous, contentHash, { eventId, meet, date })) throw new Error('unverified change to a stored Canadian meet');
  const siblings = await filesOfEvent(ctx, eventId);
  for (const sibling of siblings) {
    const edition = sibling.contentHash && verifiedEdition(sibling.contentHash);
    if (edition && (edition.title !== meet || edition.date !== date)) throw new Error('conflicting verified Canadian editions share an event');
  }
  const hints: WriteHint[] = [];
  for (const bucket of (await eventResultsByKey(ctx, eventId)).values()) {
    for (const row of bucket) {
      if (row.federation !== WCH_FEDERATION) continue;
      await ctx.db.patch(row._id, { meet, date });
      hints.push(...resultHints(row), ...resultHints({ ...row, meet, date }));
    }
  }
  for (const sibling of siblings) {
    if (sibling.meet !== meet || sibling.date !== date) await ctx.db.patch(sibling._id, { meet, date });
  }
  return hints;
}

type Incoming = Infer<typeof resultRow>;

function conflictingAttempts(a: Incoming, b: Incoming): boolean {
  return RESULT_COLUMNS.some((field) => field !== 'bodyWeight' && a[field] !== undefined && b[field] !== undefined && a[field] !== b[field]);
}

type ResultRef = { name: string; age: string };
const fileResultOf = (row: Incoming): ResultRef => ({ name: row.name, age: row.age ?? '' });
type StoredRow = Doc<'lifting_results'>;

const performanceWithoutWeight = (row: Incoming) => wchPerformanceKey({ ...row, bodyWeight: null });

function uniqueWeighIn(row: Incoming, candidates: readonly StoredRow[] | undefined) {
  if (!row.bodyWeight || !candidates) return;
  let match: StoredRow | undefined;
  for (const candidate of candidates) {
    if (!candidate.bodyWeight || agreedWchWeight(candidate.bodyWeight, row.bodyWeight) === null) continue;
    if (match) return;
    match = candidate;
  }
  return match;
}

async function reconcileResultKeys(ctx: MutationCtx, file: SettledFile, rows: Incoming[], hints: WriteHint[], finalOnly: boolean): Promise<{ file: SettledFile; rows: Incoming[] }> {
  const { eventId, meet } = file;
  if (!eventId || !meet) return { file, rows };
  const siblings = await filesOfEvent(ctx, eventId);
  if (!siblings.length) return { file, rows };
  const incomingAges = new Map(rows.map((row) => [normalizeName(row.name), row.age]));
  const differentCategory = siblings.some((sibling) =>
    sibling.results.some(({ name, age }) => {
      const incoming = incomingAges.get(normalizeName(name));
      return incoming && incoming !== age;
    }),
  );
  if (!differentCategory) return { file, rows };
  const existing = await eventResultsByKey(ctx, eventId);
  const byPerformance = new Map<string, StoredRow[]>();
  for (const group of existing.values()) {
    for (const row of group) {
      if (row.federation !== WCH_FEDERATION || row.meet !== meet || row.date !== file.date) continue;
      const key = performanceWithoutWeight(row);
      const group = byPerformance.get(key) ?? [];
      group.push(row);
      byPerformance.set(key, group);
    }
  }
  const changed = new Map<string, ResultRef>();
  const updated: Incoming[] = [];
  const keys = new Set(rows.map(resultKey));
  const occurrences = new Map<string, number>();
  const matches = new Map<Incoming, StoredRow>();
  const repeated = new Set<StoredRow>();
  const claimed = new Set<StoredRow>();
  const finalKeys = new Set(siblings.filter((sibling) => sibling.final).flatMap((sibling) => sibling.results.map((key) => resultKey({ ...key, meet }))));
  for (const row of rows) {
    const key = wchPerformanceKey(row);
    occurrences.set(key, (occurrences.get(key) ?? 0) + 1);
    const match = uniqueWeighIn(row, byPerformance.get(performanceWithoutWeight(row)));
    if (!match) continue;
    matches.set(row, match);
    if (claimed.has(match)) repeated.add(match);
    claimed.add(match);
  }
  for (const row of rows) {
    const old = matches.get(row);
    if (
      occurrences.get(wchPerformanceKey(row)) !== 1 ||
      !old?.age ||
      !row.age ||
      !row.bodyWeight ||
      repeated.has(old) ||
      (!row.snatchBest && !row.cjBest) ||
      conflictingAttempts(row, old) ||
      keys.has(resultKey(old)) ||
      existing.has(resultKey(row))
    ) {
      updated.push(row);
      continue;
    }
    const incomingIsNarrower = narrowerCategory(row.age, old.age);
    const storedIsNarrower = narrowerCategory(old.age, row.age);
    const isFinal = finalKeys.has(resultKey(old));
    if (isFinal ? incomingIsNarrower || storedIsNarrower : storedIsNarrower && !finalOnly) {
      updated.push({ ...row, age: old.age });
      keys.add(resultKey(old));
      continue;
    }
    if (incomingIsNarrower && !finalOnly) {
      const ref = { name: row.name, age: row.age };
      changed.set(resultKey(old), ref);
      await ctx.db.patch(old._id, { ...ref, nameKey: normalizeName(row.name) });
      hints.push(...resultHints(old), ...resultHints(row));
    }
    updated.push(row);
  }
  if (changed.size) {
    for (const sibling of siblings) {
      const results = sibling.results.map((key) => changed.get(resultKey({ ...key, meet })) ?? key);
      if (results.some((key, i) => key !== sibling.results[i])) await ctx.db.patch(sibling._id, { results });
    }
  }
  return { file: { ...file, results: updated.map(fileResultOf) }, rows: updated };
}

function validateRows(file: SettledFile, rows: Incoming[]) {
  if (file.status !== 'stored' || !file.eventId?.startsWith(WCH_ID_PREFIX) || !rows.length || rows.length > WCH_RESULTS_PER_FILE || file.results.length !== rows.length)
    throw new Error('invalid Canadian results batch');
  const keys = new Set<string>();
  for (const [index, row] of rows.entries()) {
    const key = file.results[index];
    if (
      row.federation !== WCH_FEDERATION ||
      row.adaptive ||
      row.eventId !== file.eventId ||
      row.meet !== file.meet ||
      row.date !== file.date ||
      key?.name !== row.name ||
      key.age !== row.age
    )
      throw new Error('Canadian result does not belong to this file');
    if (!row.age?.trim() || !row.name.trim() || !row.meet.trim() || !isValidIsoDate(row.date) || !validPerformance(row))
      throw new Error('incomplete or inconsistent Canadian result');
    const identifier = resultKey(row);
    if (keys.has(identifier)) throw new Error('duplicate Canadian result key');
    keys.add(identifier);
  }
}

export function validPerformance(row: Incoming): boolean {
  if (row.wchAffiliationConflict && (row.wchProvince !== undefined || row.wchBirthYear !== undefined)) return false;
  if (row.wchProvince !== undefined && canadianRegion(row.wchProvince) !== row.wchProvince) return false;
  if (row.wchBirthYear !== undefined && (!Number.isInteger(row.wchBirthYear) || row.wchBirthYear < 1900 || row.wchBirthYear > Number(row.date.slice(0, 4)))) return false;
  if (!RESULT_COLUMNS.every((field) => row[field] === undefined || Number.isFinite(row[field]))) return false;
  if (row.bodyWeight !== undefined && row.bodyWeight <= 0) return false;
  if (row.snatchBest === undefined || row.cjBest === undefined || row.total === undefined || row.snatchBest < 0 || row.cjBest < 0 || row.total < 0 || !isPlausibleResult(row))
    return false;
  const valid = (best: number, ...attempts: (number | undefined)[]) => !contradictsWchBest(best, attempts) && attempts.every((value) => value === undefined || value <= best);
  return valid(row.snatchBest, row.snatch1, row.snatch2, row.snatch3) && valid(row.cjBest, row.cj1, row.cj2, row.cj3);
}

function checkScan(file: SettledFile, previous: Doc<'wch_result_files'> | null, retainedId: string | null | undefined) {
  const edition = file.contentHash && verifiedEdition(file.contentHash);
  if (!edition || file.meet !== edition.title || file.date !== edition.date || file.eventId !== (retainedId ?? wchEventId(edition.title, edition.date)))
    throw new Error('scan does not match a verified Canadian edition');
  if (previous?.status !== 'empty' || previous.results.length || previous.contentHash !== file.contentHash || previous.source !== file.source)
    throw new Error('expected an unparsed Canadian scan with the same source and hash');
}

function onlyCanadianMatch(matches: StoredRow[]): StoredRow[] {
  const canadian = matches.filter(({ federation }) => federation === WCH_FEDERATION);
  if (canadian.length > 1) throw new Error('multiple Canadian results share a lifter and category');
  return canadian;
}

export const settleWchResultFile = internalMutation({
  args: {
    file: settledFile,
    verifiedScan: v.optional(v.boolean()),
    allowShrink: v.optional(v.boolean()),
    preserve: v.optional(v.boolean()),
    rows: v.optional(v.array(resultRow)),
  },
  handler: async (ctx, { file, allowShrink, preserve, rows, verifiedScan }): Promise<{ deleted: number; status: Doc<'wch_result_files'>['status'] }> => {
    if (rows) {
      validateRows(file, rows);
      rows = (await sortedBySuppression(ctx, rows)).shown;
      file = { ...file, results: rows.map(fileResultOf) };
    }
    if (preserve && allowShrink) throw new Error('a Canadian backfill cannot prune results');
    const now = Date.now();
    const previous = await ledgerEntry(ctx, file.url);
    if (previous?.final) throw new Error('the stored results of this Canadian file are final');
    const stored = rows && file.contentHash ? await storedEdition(ctx, file.contentHash, file) : null;
    if (verifiedScan) {
      if (!rows || !preserve) throw new Error('verified Canadian scans require a guarded results batch');
      checkScan(file, previous, stored?.eventId);
    }
    const holdsResults = !!previous?.results.length;
    if (file.status === 'failed' || file.status === 'unreadable') {
      if (preserve && holdsResults && file.status === 'failed') {
        await ctx.db.patch(previous._id, { checkedAt: now, error: file.error });
        return { deleted: 0, status: previous.status };
      }
      const attempts = (previous?.attempts ?? 0) + 1;
      const status = file.status === 'unreadable' || attempts >= MAX_FILE_ATTEMPTS ? 'unreadable' : 'failed';
      const failed = { status, attempts, error: file.error, checkedAt: now } as const;
      if (previous) await ctx.db.patch(previous._id, failed);
      else await ctx.db.insert('wch_result_files', { ...file, ...failed, results: [], firstSeenAt: now });
      return { deleted: 0, status };
    }
    const replay = (!!rows || file.status === 'empty') && replaysResults(previous, file.contentHash);
    const keep = holdsResults && (preserve || (!allowShrink && (replay || file.status === 'mirror')));
    if (keep && file.status !== 'stored') {
      await ctx.db.patch(previous._id, { checkedAt: now, error: 'kept previous results after an empty or duplicate read' });
      return { deleted: 0, status: previous.status };
    }
    if (file.status === 'empty' && holdsResults) throw new Error('a read that finds no results cannot delete the stored ones');
    if (keep && previous.eventId !== file.eventId) throw new Error('backfill cannot move existing Canadian results');
    const sourceFile = stored ?? (keep ? previous : null);
    if (rows && file.contentHash && file.eventId) {
      const edition = verifiedEdition(file.contentHash);
      if (edition && (file.meet !== edition.title || file.date !== edition.date)) throw new Error('unverified change to a stored Canadian meet');
      const retainedId = retainedFileId(previous, file);
      if ((stored && stored.eventId !== file.eventId) || (retainedId && retainedId !== file.eventId)) throw new Error('wrong event for a verified Canadian edition');
      if (edition && !stored && previous?.eventId !== file.eventId && file.eventId !== wchEventId(edition.title, edition.date)) {
        const siblings = await filesOfEvent(ctx, file.eventId);
        if (!siblings.some((sibling) => sibling.status === 'stored' && sibling.meet === edition.title && sibling.date === edition.date))
          throw new Error('wrong event for a verified Canadian edition');
      }
    }
    const hints = sourceFile && rows ? await correctEdition(ctx, sourceFile, file) : [];
    if (rows) {
      const agreed = await reconcileResultKeys(ctx, file, rows, hints, allowShrink ?? false);
      file = agreed.file;
      rows = agreed.rows;
    }
    const current = previous && hints.length ? await ledgerEntry(ctx, file.url) : previous;
    const next = keep && current ? retainedKeys(current, file) : file;
    const { dropped, refusal, held } = keep ? { dropped: [], refusal: null, held: undefined } : await shrinkRefusal(ctx, next, current);
    if (!allowShrink && refusal !== null) throw new Error(refusal);
    if (rows) {
      const newEvent = previous?.eventId !== file.eventId;
      const guardAll = !allowShrink && (preserve || keep || !previous?.results.length || newEvent);
      const guardedKeys = guardAll ? undefined : newEvent && file.eventId ? await heldElsewhere(ctx, file.url, file.eventId) : held;
      const isGuarded = (row: Incoming) => !guardedKeys || guardedKeys.has(resultKey(row));
      await writeResults(ctx, rows, {
        allowShrink,
        hints,
        storedMatches: onlyCanadianMatch,
        merge: (incoming, stored) => (allowShrink && !isGuarded(incoming) ? incoming : keepVerifiedLifts(incoming, stored, isGuarded(incoming))),
      });
    }
    const deleted = await deleteDropped(ctx, dropped);
    const settled = { ...next, attempts: 0, error: file.error, checkedAt: now, ...(verifiedScan ? { final: true as const } : {}) };
    if (previous) await ctx.db.replace(previous._id, { ...settled, firstSeenAt: previous.firstSeenAt });
    else await ctx.db.insert('wch_result_files', { ...settled, firstSeenAt: now });
    return { deleted, status: file.status };
  },
});

export const WCH_FINAL_FILES_MAX = 20;

export const finishWchFiles = internalMutation({
  args: { files: v.array(v.object({ url: v.string(), results: v.number() })) },
  handler: async (ctx, { files }) => {
    if (files.length > WCH_FINAL_FILES_MAX) throw new Error(`at most ${WCH_FINAL_FILES_MAX} files a call, got ${files.length}`);
    for (const { url, results } of files) {
      const entry = await ledgerEntry(ctx, url);
      if (!entry?.eventId || !['stored', 'failed', 'unreadable'].includes(entry.status)) throw new Error(`no stored Canadian results for ${url}`);
      const stored = await eventResultsByKey(ctx, entry.eventId);
      const held = keysOf(entry).filter((key) => stored.get(resultKey(key))?.some((row) => row.federation === WCH_FEDERATION)).length;
      if (entry.results.length !== results || held !== results) throw new Error(`expected ${results} results of ${url}, the ledger lists ${entry.results.length} and ${held} are stored`);
      await ctx.db.patch(entry._id, { status: 'stored', attempts: 0, error: undefined, final: true });
    }
    return { files: files.length };
  },
});
