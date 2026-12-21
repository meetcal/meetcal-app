import { v, type Infer } from 'convex/values';
import type { Doc } from '../_generated/dataModel';
import { internalMutation, type QueryCtx } from '../_generated/server';
import { readAll } from '../lib/boundedRead';
import { canonicalJson } from '../lib/json';
import { normalizeName } from '../lib/names';
import { compareBytes } from '../lib/sort';
import { sha256Hex } from '../lib/tokens';
import { WCH_FEDERATION, WCH_ID_PREFIX, wchEventId } from '../lib/wch';
import { verifiedEdition } from '../scrapers/parse/wchEditions';
import type { WriteHint } from './hints';
import { deleteResultRows, RESULT_PRUNE_BATCH, resultHints, resultKey, sameResultEntry } from './results';
import { filesOfEdition, filesOfEvent } from './wchFiles';
import { validPerformance } from './wchResults';

type Source = Doc<'wch_result_files'>;
type Row = Doc<'lifting_results'>;

const EDITION_LIMIT = 3;
const editionPair = v.object({ keepEventId: v.string(), removeEventId: v.string(), expectedCount: v.number() });
type EditionPair = Infer<typeof editionPair>;

function byId(a: { _id: string }, b: { _id: string }) {
  return compareBytes(a._id, b._id);
}

export function wchEditionDigest(editions: EditionPair[], files: Source[], rows: Row[]) {
  return sha256Hex(canonicalJson({ editions, files: [...files].sort(byId), rows: [...rows].sort(byId) }));
}

const entryKey = (row: { name: string; age?: string }) => resultKey({ name: row.name, age: row.age, meet: '' });

async function referencedResults(ctx: QueryCtx, eventId: string, expected: number, files: Source[]) {
  const rows = await readAll(
    ctx.db.query('lifting_results').withIndex('by_event_and_name', (q) => q.eq('eventId', eventId)),
    expected,
    'results of a verified Canadian event',
  );
  const indexed = new Map(rows.map((row) => [entryKey(row), row]));
  if (rows.length !== expected || indexed.size !== expected) throw new Error('missing or ambiguous Canadian performances');
  for (const row of rows) {
    if (
      row.federation !== WCH_FEDERATION ||
      row.adaptive ||
      row.lifterId !== undefined ||
      row.soleLifterId !== undefined ||
      row.lifterMatch !== undefined ||
      row.legacyId !== undefined ||
      !row.age?.trim() ||
      !row.name.trim() ||
      row.nameKey !== normalizeName(row.name) ||
      !validPerformance(row)
    )
      throw new Error('expected unlinked, valid Canadian performances');
  }
  const referenced = new Set<string>();
  for (const file of files) {
    for (const ref of file.results) {
      const key = entryKey(ref);
      const row = indexed.get(key);
      if (!row || row.name !== ref.name || row.meet !== file.meet || row.date !== file.date) throw new Error('Canadian ledger does not match the stored performance');
      referenced.add(key);
    }
  }
  if (referenced.size !== expected) throw new Error('a Canadian performance lacks a source');
  return indexed;
}

function combinedFacts(row: Row, other: Row) {
  return { bodyWeight: row.bodyWeight ?? other.bodyWeight, wchProvince: row.wchProvince ?? other.wchProvince };
}

async function verifyPair(ctx: QueryCtx, { keepEventId, removeEventId, expectedCount }: EditionPair) {
  if (!Number.isInteger(expectedCount) || expectedCount < 1 || expectedCount > RESULT_PRUNE_BATCH) throw new Error('invalid Canadian copy count');
  const originals = await filesOfEvent(ctx, keepEventId);
  const copies = await filesOfEvent(ctx, removeEventId);
  const files = [...originals, ...copies];
  const hash = copies[0]?.contentHash;
  const edition = hash && verifiedEdition(hash);
  if (
    !hash ||
    !edition ||
    files.length !== edition.hashes.length ||
    removeEventId !== wchEventId(edition.title, edition.date) ||
    !originals.length ||
    files.some(
      (file) =>
        file.status !== 'stored' ||
        !file.results.length ||
        !file.meet ||
        file.date !== edition.date ||
        !file.contentHash ||
        verifiedEdition(file.contentHash) !== edition,
    ) ||
    copies.some((file) => file.meet !== edition.title) ||
    new Set(files.map((file) => file.contentHash)).size !== edition.hashes.length ||
    (await filesOfEdition(ctx, edition)).length !== files.length
  )
    throw new Error('expected all and only the files of one verified Canadian edition');
  const keep = await referencedResults(ctx, keepEventId, expectedCount, originals);
  const remove = await referencedResults(ctx, removeEventId, expectedCount, copies);
  const updates = [];
  for (const [key, row] of keep) {
    const copy = remove.get(key);
    if (!copy || copy.name !== row.name || copy._creationTime <= row._creationTime) throw new Error('expected a newer Canadian copy with the same name and division');
    const patch = { meet: edition.title, ...combinedFacts(row, copy) };
    const merged = { ...row, ...patch };
    if (!sameResultEntry(merged, { ...copy, ...combinedFacts(copy, row) }) || !validPerformance(merged)) throw new Error('Canadian performances disagree');
    updates.push({ row, patch });
  }
  return { keepEventId, meet: edition.title, files, updates, removed: [...remove.values()] };
}

export const reconcileWchEditions = internalMutation({
  args: { editions: v.array(editionPair), expectedDigest: v.string(), dryRun: v.boolean() },
  handler: async (ctx, { editions, expectedDigest, dryRun }) => {
    if (!editions.length || editions.length > EDITION_LIMIT) throw new Error('invalid number of Canadian editions');
    const ids = editions.flatMap(({ keepEventId, removeEventId }) => [keepEventId, removeEventId]);
    if (ids.some((id) => !id.startsWith(WCH_ID_PREFIX)) || new Set(ids).size !== ids.length) throw new Error('expected distinct Canadian event IDs');
    const checked = [];
    for (const edition of editions) checked.push(await verifyPair(ctx, edition));
    const files = checked.flatMap((entry) => entry.files);
    const updates = checked.flatMap((entry) => entry.updates);
    const removed = checked.flatMap((entry) => entry.removed);
    const digest = await wchEditionDigest(editions, files, [...updates.map(({ row }) => row), ...removed]);
    if (digest !== expectedDigest) throw new Error('Canadian results or ledger changed since backup');
    const report = {
      verified: removed.length,
      files: files.length,
      weighIns: updates.filter(({ row, patch }) => patch.bodyWeight !== row.bodyWeight).length,
      provinces: updates.filter(({ row, patch }) => patch.wchProvince !== row.wchProvince).length,
    };
    if (dryRun) return { ...report, deleted: 0 };
    const hints: WriteHint[] = [];
    for (const { row, patch } of updates) {
      if (row.meet !== patch.meet) hints.push(...resultHints(row));
      if (row.meet !== patch.meet || row.bodyWeight !== patch.bodyWeight || row.wchProvince !== patch.wchProvince) await ctx.db.patch(row._id, patch);
    }
    for (const entry of checked) {
      for (const file of entry.files) {
        if (file.eventId !== entry.keepEventId || file.meet !== entry.meet) await ctx.db.patch(file._id, { eventId: entry.keepEventId, meet: entry.meet });
      }
    }
    return { ...report, deleted: await deleteResultRows(ctx, removed, hints) };
  },
});
