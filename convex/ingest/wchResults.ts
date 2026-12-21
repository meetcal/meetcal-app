import { v, type Infer } from 'convex/values';
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from '../_generated/server';
import type { Doc } from '../_generated/dataModel';
import { normalizeName } from '../lib/names';
import { isPlausibleResult } from '../lib/plausible';
import { isValidIsoDate } from '../lib/validation';
import { canadianRegion } from '../lib/wsoSources';
import { readAll } from '../lib/boundedRead';
import { exceedsShrink, RESULT_COLUMNS } from '../lib/shrinkGuard';
import { enoughMatched, MATCH_SAMPLE, MAX_FILE_ATTEMPTS, narrowerCategory, type MatchSample } from '../scrapers/parse/wchResults';
import { verifiedEdition } from '../scrapers/parse/wchEditions';
import { agreedWchWeight, contradictsWchBest, WCH_FEDERATION, WCH_ID_PREFIX, wchEventId, wchPerformanceKey, withoutWchNotes } from '../lib/wch';
import { liftingResultsFields, wchResultFileStatus } from '../schema';
import type { WriteHint } from './hints';
import { cjWasSnatchRank, deleteResultRows, eventResultsByKey, resultHints, resultKey, sameResultEntry, writeResults } from './results';

export const WCH_FILES_OF_ONE_KEY_MAX = 50;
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

export async function filesOfEvent(ctx: QueryCtx, eventId: string): Promise<Doc<'wch_result_files'>[]> {
  return await readAll(
    ctx.db.query('wch_result_files').withIndex('by_eventId', (q) => q.eq('eventId', eventId)),
    WCH_FILES_OF_ONE_KEY_MAX,
    'Weightlifting Canada result files of one event',
  );
}

function filesWithHash(ctx: QueryCtx, contentHash: string) {
  return readAll(
    ctx.db.query('wch_result_files').withIndex('by_contentHash', (q) => q.eq('contentHash', contentHash)),
    WCH_FILES_OF_ONE_KEY_MAX,
    'Weightlifting Canada result files with the same bytes',
  );
}

export async function filesOfEdition(ctx: QueryCtx, contentHash: string, sameBytes?: Doc<'wch_result_files'>[]) {
  const edition = verifiedEdition(contentHash);
  const files: Doc<'wch_result_files'>[] = [];
  if (!edition || edition.hashes.length < 2) return files;
  for (const hash of edition.hashes) {
    const sources = hash === contentHash && sameBytes ? sameBytes : await filesWithHash(ctx, hash);
    for (const source of sources) if (source.eventId && (source.status === 'stored' || source.results.length)) files.push(source);
  }
  return files;
}

async function storedEdition(ctx: QueryCtx, contentHash: string, sameBytes?: Doc<'wch_result_files'>[]) {
  const files = await filesOfEdition(ctx, contentHash, sameBytes);
  if (new Set(files.map((source) => source.eventId)).size > 1) throw new Error('verified edition spans multiple Canadian event IDs');
  const edition = verifiedEdition(contentHash);
  return files.find((source) => source.meet !== edition?.title || source.date !== edition.date) ?? files[0] ?? null;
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

function verifiedCorrection(previous: Doc<'wch_result_files'> | null, contentHash: string, identity: KnownEvent | null): KnownEvent | null {
  if (!previous?.eventId || !identity) return null;
  const edition = verifiedEdition(contentHash);
  if (previous.contentHash !== contentHash && (!edition || !previous.contentHash || verifiedEdition(previous.contentHash) !== edition)) return null;
  if (edition ? identity.date !== edition.date || identity.meet !== edition.title : !approximate(previous.eventId)) return null;
  return { ...identity, eventId: previous.eventId };
}

function retainsResults(previous: Doc<'wch_result_files'> | null, contentHash: string | null, preserve: boolean | undefined, sameDocumentRead: boolean): boolean {
  return !!previous?.results.length && (preserve || (sameDocumentRead && contentHash !== null && previous.contentHash === contentHash));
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
    const mirrorOf = sameBytes.find((file) => file.url !== url && file.status === 'stored')?.url ?? null;
    const sourceFile = await storedEdition(ctx, contentHash, sameBytes);
    const correction = verifiedCorrection(sourceFile ?? previous, contentHash, identity);
    const matched = window === null || mirrorOf || correction ? null : await eventOfLifters(ctx, sample, window.from, window.to);
    const known = correction ?? (await datedMatch(ctx, matched, identity, contentHash));
    const sibling = !known && !mirrorOf && identity && !verifiedEdition(contentHash) ? await eventOfSiblings(ctx, url, identity.eventId) : null;
    const event = mirrorOf === null ? (known ?? sibling ?? identity) : null;
    if (event === null && mirrorOf === null) return { mirrorOf, event, refusal: null };
    if (retainsResults(previous, contentHash, preserve, event !== null)) {
      const moving = previous?.eventId && previous.results.length && event && previous.eventId !== event.eventId;
      return { mirrorOf, event, refusal: moving ? 'backfill would move a stored file to another event' : null };
    }
    const settled: SettledKeys =
      event === null
        ? { url, source, status: 'mirror', eventId: null, meet: null, results: [] }
        : { url, source, status: 'stored', eventId: event.eventId, meet: event.meet, results };
    const { refusal } = await shrinkRefusal(ctx, settled, previous);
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
    if (sibling.url !== file.url) await ctx.db.patch(sibling._id, { meet, date });
  }
  return hints;
}

type Incoming = Infer<typeof resultRow>;

function conflictingAttempts(a: Incoming, b: Incoming, ranks?: ReadonlyMap<string, number>): boolean {
  return RESULT_COLUMNS.some((field) => field !== 'bodyWeight' && a[field] !== undefined && b[field] !== undefined && a[field] !== b[field] && !(field === 'cj1' && cjWasSnatchRank(b, ranks)));
}

type ResultRef = { name: string; age: string };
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

function originalLabel(row: Incoming): string | undefined {
  const age = /^Masters \((\d{2})-\d{2}\) ((?:Men|Women)'s)$/.exec(row.age ?? '');
  return age ? `Open ${age[2]} ${age[1]}kg` : undefined;
}

function previousWchName(name: string): string {
  return withoutWchNotes(name)
    .replace(/\b(?:guest|inv|dnf)\b\.?|^yes\s+|\s+(?:à venir|n-?d|owa|(?:fe)?male|io\))$/gi, ' ')
    .trim();
}

function unchangedFileKey(row: Incoming, previous: boolean): string {
  const name = previous ? previousWchName(row.name) : row.name;
  const words = normalizeName(name).split(' ').sort();
  return wchPerformanceKey(row, words.join(' '));
}

function sameFileRepairs(previous: Doc<'wch_result_files'> | undefined, existing: Map<string, StoredRow[]>, meet: string) {
  const candidates = new Map<string, StoredRow[]>();
  for (const key of previous?.results ?? []) {
    const stored = existing.get(resultKey({ ...key, meet }));
    const row = stored?.length === 1 ? stored[0] : undefined;
    if (!row || row.federation !== WCH_FEDERATION || !row.bodyWeight) continue;
    const match = unchangedFileKey(row, true);
    const group = candidates.get(match) ?? [];
    group.push(row);
    candidates.set(match, group);
  }
  return (row: Incoming) => {
    const label = originalLabel(row);
    const matches =
      candidates
        .get(unchangedFileKey(row, false))
        ?.filter((old) => old.date === row.date && old.age && (old.age === row.age || old.age === label) && !conflictingAttempts(row, old)) ?? [];
    const exact = matches.filter((old) => normalizeName(old.name) === normalizeName(row.name));
    if (exact.length) return exact.length === 1 ? exact[0] : undefined;
    const first = matches[0];
    return first && matches.every((old) => sameResultEntry(old, first)) ? first : undefined;
  };
}

async function reconcileResultKeys(ctx: MutationCtx, file: SettledFile, rows: Incoming[], hints: WriteHint[], ranks: Map<string, number>): Promise<{ file: SettledFile; rows: Incoming[] }> {
  const { eventId, meet } = file;
  if (!eventId || !meet) return { file, rows };
  const siblings = await filesOfEvent(ctx, eventId);
  if (!siblings.length) return { file, rows };
  const previous = siblings.find((s) => s.url === file.url && file.contentHash && s.contentHash === file.contentHash);
  const incomingAges = new Map(rows.map((row) => [normalizeName(row.name), row.age]));
  const changedName = previous?.results.some((r) => !incomingAges.has(normalizeName(r.name)));
  const differentCategory = siblings.some((sibling) =>
    sibling.results.some(({ name, age }) => {
      const incoming = incomingAges.get(normalizeName(name));
      return incoming && incoming !== age;
    }),
  );
  if (!changedName && !differentCategory) return { file, rows };
  const existing = await eventResultsByKey(ctx, eventId);
  const repair = sameFileRepairs(previous, existing, meet);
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
  for (const row of rows) {
    const key = unchangedFileKey(row, false);
    occurrences.set(key, (occurrences.get(key) ?? 0) + 1);
    const match = uniqueWeighIn(row, byPerformance.get(performanceWithoutWeight(row)));
    if (!match) continue;
    matches.set(row, match);
    if (claimed.has(match)) repeated.add(match);
    claimed.add(match);
  }
  for (const row of rows) {
    const sameFile = repair(row);
    const old = sameFile ?? matches.get(row);
    if (
      occurrences.get(unchangedFileKey(row, false)) !== 1 ||
      !old?.age ||
      !row.age ||
      !row.bodyWeight ||
      (!sameFile && (repeated.has(old) || (!row.snatchBest && !row.cjBest) || conflictingAttempts(row, old, ranks))) ||
      keys.has(resultKey(old)) ||
      existing.has(resultKey(row))
    ) {
      updated.push(row);
      continue;
    }
    if (narrowerCategory(old.age, row.age)) {
      updated.push({ ...row, age: old.age });
      keys.add(resultKey(old));
      continue;
    }
    if (sameFile || narrowerCategory(row.age, old.age)) {
      const ref = { name: row.name, age: row.age };
      const rank = ranks.get(resultKey(old));
      if (rank !== undefined) ranks.set(resultKey(row), rank);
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
  const results = updated.map((row) => ({ name: row.name, age: row.age ?? '' }));
  return { file: { ...file, results }, rows: updated };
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

const rankEvidence = v.union(v.number(), v.null(), v.array(v.object({ age: v.string(), rank: v.number() })));

function previousRanks(previous: Doc<'wch_result_files'> | null, file: SettledFile, rows: Incoming[], ranks: Infer<typeof rankEvidence>[] | undefined) {
  const snatchRanks = new Map<string, number>();
  if (!ranks || !previous || !file.contentHash || previous.contentHash !== file.contentHash) return snatchRanks;
  if (ranks.length !== rows.length) throw new Error('expected a snatch rank position for each Canadian row');
  const known = new Set(previous.results.map((key) => resultKey({ ...key, meet: file.meet ?? '' })));
  for (const [index, row] of rows.entries()) {
    const entry = ranks[index];
    if (!entry) continue;
    for (const { age, rank } of typeof entry === 'number' ? [{ age: row.age, rank: entry }] : entry) {
      const key = resultKey({ name: row.name, meet: row.meet, age });
      if (Number.isInteger(rank) && rank > 0 && known.has(key)) snatchRanks.set(key, rank);
    }
  }
  return snatchRanks;
}

export const settleWchResultFile = internalMutation({
  args: {
    file: settledFile,
    verifiedScan: v.optional(v.boolean()),
    allowShrink: v.optional(v.boolean()),
    preserve: v.optional(v.boolean()),
    rows: v.optional(v.array(resultRow)),
    snatchRanks: v.optional(v.array(rankEvidence)),
  },
  handler: async (ctx, { file, allowShrink, preserve, rows, verifiedScan, snatchRanks }): Promise<{ deleted: number; status: Doc<'wch_result_files'>['status'] }> => {
    if (rows) validateRows(file, rows);
    if (preserve && allowShrink) throw new Error('a Canadian backfill cannot prune results');
    const now = Date.now();
    const previous = await ledgerEntry(ctx, file.url);
    const stored = rows && file.contentHash ? await storedEdition(ctx, file.contentHash) : null;
    if (verifiedScan) {
      if (!rows || !preserve) throw new Error('verified Canadian scans require a guarded results batch');
      checkScan(file, previous, stored?.eventId);
    }
    if (file.status === 'failed' || file.status === 'unreadable') {
      const attempts = (previous?.attempts ?? 0) + 1;
      const status = file.status === 'unreadable' || attempts >= MAX_FILE_ATTEMPTS ? 'unreadable' : 'failed';
      const failed = { status, attempts, error: file.error, checkedAt: now } as const;
      if (previous) await ctx.db.patch(previous._id, failed);
      else await ctx.db.insert('wch_result_files', { ...file, ...failed, results: [], firstSeenAt: now });
      return { deleted: 0, status };
    }
    const keep = previous && retainsResults(previous, file.contentHash, preserve, !allowShrink && (!!rows || file.status === 'empty'));
    if (keep && file.status !== 'stored') {
      await ctx.db.patch(previous._id, { checkedAt: now, error: 'kept previous results after an empty or duplicate read' });
      return { deleted: 0, status: previous.status };
    }
    if (keep && previous.eventId !== file.eventId) throw new Error('backfill cannot move existing Canadian results');
    const sourceFile = stored ?? (keep ? previous : null);
    if (rows && file.contentHash && file.eventId) {
      const edition = verifiedEdition(file.contentHash);
      if (edition && (file.meet !== edition.title || file.date !== edition.date)) throw new Error('unverified change to a stored Canadian meet');
      if (stored && stored.eventId !== file.eventId) throw new Error('wrong event for a verified Canadian edition');
      if (edition && !stored && previous?.eventId !== file.eventId && file.eventId !== wchEventId(edition.title, edition.date)) {
        const siblings = await filesOfEvent(ctx, file.eventId);
        if (!siblings.some((sibling) => sibling.status === 'stored' && sibling.meet === edition.title && sibling.date === edition.date))
          throw new Error('wrong event for a verified Canadian edition');
      }
    }
    const hints = sourceFile && rows ? await correctEdition(ctx, sourceFile, file) : [];
    const ranks = previousRanks(previous, file, rows ?? [], snatchRanks);
    if (rows && !allowShrink) {
      const agreed = await reconcileResultKeys(ctx, file, rows, hints, ranks);
      file = agreed.file;
      rows = agreed.rows;
    }
    const current = previous && hints.length ? await ledgerEntry(ctx, file.url) : previous;
    const next = keep && current ? retainedKeys(current, file) : file;
    const { dropped, refusal, held } = keep ? { dropped: [], refusal: null, held: undefined } : await shrinkRefusal(ctx, next, current);
    if (!allowShrink && refusal !== null) throw new Error(refusal);
    if (rows) {
      const guardedKeys = preserve || keep || !previous?.results.length || previous.eventId !== file.eventId ? undefined : held;
      await writeResults(ctx, rows, allowShrink, hints, { snatchRanks: ranks, guardedKeys });
    }
    const deleted = await deleteDropped(ctx, dropped);
    const settled = { ...next, attempts: 0, error: file.error, checkedAt: now };
    if (previous) await ctx.db.replace(previous._id, { ...settled, firstSeenAt: previous.firstSeenAt });
    else await ctx.db.insert('wch_result_files', { ...settled, firstSeenAt: now });
    return { deleted, status: file.status };
  },
});

export const WCH_FORGET_PAGE = 100;

const COPY_FILE_LIMIT = 3;
const copyGroup = v.object({
  url: v.string(),
  contentHash: v.string(),
  pairs: v.array(v.object({ keep: v.id('lifting_results'), remove: v.id('lifting_results'), expected: resultRow, keepName: v.string() })),
});

function matchesVerifiedRow(row: StoredRow, expected: Incoming, keys: Set<string>): boolean {
  return (
    row.eventId === expected.eventId &&
    row.meet === expected.meet &&
    row.date === expected.date &&
    row.age === expected.age &&
    row.nameKey === normalizeName(row.name) &&
    sameResultEntry(row, expected) &&
    keys.has(resultKey(row)) &&
    !row.lifterId &&
    !row.soleLifterId &&
    row.legacyId === undefined
  );
}

async function checkedCopies(ctx: MutationCtx, { url, contentHash, pairs }: Infer<typeof copyGroup>) {
  const file = await ledgerEntry(ctx, url);
  if (!file?.eventId?.startsWith(WCH_ID_PREFIX) || !file.meet || file.status !== 'stored' || !contentHash || contentHash !== file.contentHash)
    throw new Error('Canadian result file has changed since verification');
  const { eventId, meet } = file;
  const held = await heldElsewhere(ctx, url, eventId);
  const keys = new Set(file.results.map((ref) => resultKey({ ...ref, meet })));
  const removals = new Map<string, StoredRow>();
  for (const pair of pairs) {
    const keep = await ctx.db.get(pair.keep);
    const remove = await ctx.db.get(pair.remove);
    if (
      !keep ||
      !remove ||
      pair.expected.federation !== WCH_FEDERATION ||
      pair.expected.adaptive !== false ||
      pair.expected.eventId !== eventId ||
      pair.expected.date !== file.date ||
      pair.expected.meet !== meet ||
      !pair.expected.age ||
      RESULT_COLUMNS.some((field) => pair.expected[field] === undefined) ||
      !validPerformance(pair.expected) ||
      keep.name !== pair.keepName ||
      remove.name !== pair.expected.name ||
      previousWchName(remove.name) === remove.name ||
      unchangedFileKey(keep, true) !== unchangedFileKey(remove, true) ||
      !matchesVerifiedRow(keep, pair.expected, keys) ||
      !matchesVerifiedRow(remove, pair.expected, keys) ||
      resultKey(keep) === resultKey(remove) ||
      held.has(resultKey(remove))
    )
      throw new Error('Canadian results no longer match the verified copy and keeper');
    removals.set(resultKey(remove), remove);
  }
  const results = file.results.filter((ref) => !removals.has(resultKey({ ...ref, meet })));
  if (file.results.length - results.length !== pairs.length) throw new Error('ambiguous Canadian file references');
  return { id: file._id, results, removed: [...removals.values()] };
}

export const removeWchResultCopies = internalMutation({
  args: { files: v.array(copyGroup), dryRun: v.boolean() },
  handler: async (ctx, { files, dryRun }) => {
    if (!files.length || files.length > COPY_FILE_LIMIT || new Set(files.map((f) => f.url)).size !== files.length)
      throw new Error('expected distinct Canadian result files within the copy verification limit');
    const count = files.reduce((total, file) => total + file.pairs.length, 0);
    if (count > WCH_FORGET_PAGE || files.some((f) => !f.pairs.length)) throw new Error('invalid number of Canadian copies');
    const ids = files.flatMap(({ pairs }) => pairs.flatMap(({ keep, remove }) => [keep, remove]));
    if (new Set(ids).size !== ids.length) throw new Error('each Canadian result must occur in exactly one pair');
    const checked = [];
    for (const file of files) checked.push(await checkedCopies(ctx, file));
    if (dryRun) return { verified: count, deleted: 0 };
    for (const { id, results } of checked) await ctx.db.patch(id, { results });
    return {
      verified: count,
      deleted: await deleteResultRows(
        ctx,
        checked.flatMap((file) => file.removed),
      ),
    };
  },
});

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
