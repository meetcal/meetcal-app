import { reconcileWchEditions } from '../convex/ingest';
import { canonicalJson, itemAt } from '../convex/lib/json';
import { sha256Hex } from '../convex/lib/tokens';
import { wchEventId } from '../convex/lib/wch';
import { verifiedEdition } from '../convex/scrapers/parse/wchEditions';
import { fakeMutationCtx, handlerOf } from './fakeDb';

type Pair = { keepEventId: string; removeEventId: string; expectedCount: number };
const reconcile = handlerOf<{ editions: Pair[]; expectedDigest: string; dryRun: boolean }>(reconcileWchEditions);

function fixture() {
  const book = 'ad57759a9584f72b7e2adba737008d1014539c7411c21d0c0ac436d3014e70ae';
  const edition = verifiedEdition(book);
  if (!edition) throw new Error('missing Junior championships');
  const { date, title: meet } = edition;
  const old = '2019 JR Nationals';
  const keepEventId = wchEventId(old, date);
  const removeEventId = wchEventId(meet, date);
  const other = itemAt(edition.hashes, 1);
  const reference = { name: 'Ann Lee', age: "Junior Women's 59kg" };
  const row = { ...reference, federation: 'WCH', nameKey: 'ann lee', adaptive: false, date, snatch1: -50, snatchBest: 51, cjBest: 60, total: 111 };
  const original = { ...row, eventId: keepEventId, meet: old, wchProvince: 'Ontario' };
  const copy = { ...row, eventId: removeEventId, meet, bodyWeight: 57.5 };
  const file = { date, source: 'on', status: 'stored', results: [reference], checkedAt: 1 };
  const standalone = { ...file, url: 'standalone', eventId: keepEventId, meet: old, contentHash: other };
  const archive = { ...file, url: 'archive', eventId: removeEventId, meet, contentHash: book };
  const store = fakeMutationCtx({ lifting_results: [original, copy], wch_result_files: [archive, standalone] });
  const pair = { keepEventId, removeEventId, expectedCount: 1 };
  const snapshot = () => ({ files: store.docs('wch_result_files'), rows: store.docs('lifting_results') });
  const args = async (editions = [pair]) => ({ editions, expectedDigest: await sha256Hex(canonicalJson({ editions, ...snapshot() })), dryRun: false });
  return { ...store, pair, args, meet, old, original, copy, archive, standalone, snapshot };
}

describe('reconciling verified Canadian editions', () => {
  it('checks the entire backup without writing, then keeps the older ID, complementary facts, ledger and refreshed histories', async () => {
    const { ctx, docs, rows, scheduled, meet, old, original, copy, args, snapshot } = fixture();
    const before = snapshot();
    const input = await args();
    const report = { verified: 1, files: 2, weighIns: 1, provinces: 0 };
    expect(await reconcile(ctx, { ...input, dryRun: true })).toEqual({ ...report, deleted: 0 });
    expect(snapshot()).toEqual(before);
    expect(scheduled).toHaveLength(0);
    expect(await reconcile(ctx, input)).toEqual({ ...report, deleted: 1 });
    expect(docs('lifting_results')).toEqual([{ ...before.rows[0], meet, bodyWeight: copy.bodyWeight }]);
    expect(docs('wch_result_files')).toEqual(before.files.map((file) => ({ ...file, meet, eventId: original.eventId })));
    expect(rows('athlete_history')).toMatchObject([{ nameKey: original.nameKey, json: expect.stringContaining(meet) }]);
    expect(rows('athlete_summary')).toMatchObject([{ nameKey: original.nameKey, latest: '[]', marks: '[]' }]);
    expect(rows('view_hints')).toEqual(expect.arrayContaining([old, meet].map((key) => expect.objectContaining({ kind: 'meet', key }))));
    expect(scheduled).toHaveLength(1);
    await expect(reconcile(ctx, input)).rejects.toThrow('one verified Canadian edition');
    expect(docs('lifting_results')).toHaveLength(1);
  });

  it('preserves zero totals and a province absent from the earlier sheet without filling missing attempts', async () => {
    const { ctx, rows, args, snapshot } = fixture();
    const [first, second] = snapshot().rows;
    if (!first || !second) throw new Error('missing copies');
    const partial = { snatchBest: 0, total: 0 };
    await ctx.db.patch(first._id, { ...partial, wchProvince: undefined });
    await ctx.db.patch(second._id, { ...partial, wchProvince: 'Québec' });
    expect(await reconcile(ctx, await args())).toMatchObject({ deleted: 1, provinces: 1 });
    expect(rows('lifting_results')).toMatchObject([{ ...partial, wchProvince: 'Québec', snatch1: -50 }]);
    expect(rows('lifting_results')[0]).not.toHaveProperty('snatch2');
  });

  it.each(['files', 'rows'] as const)('stops if %s change between preview and execution, even when the performances still agree', async (table) => {
    const { ctx, args, snapshot, scheduled } = fixture();
    const input = await args();
    await reconcile(ctx, { ...input, dryRun: true });
    const doc = itemAt(snapshot()[table], 0);
    await ctx.db.patch(doc._id, table === 'files' ? { checkedAt: 2 } : { bodyWeight: 57.5 });
    const changed = snapshot();
    await expect(reconcile(ctx, input)).rejects.toThrow('changed since backup');
    expect(snapshot()).toEqual(changed);
    expect(scheduled).toHaveLength(0);
  });

  it.each([
    { federation: 'USAW' },
    { adaptive: true },
    { legacyId: 1 },
    { soleLifterId: 'legacy' },
    { lifterId: 'linked' },
    { nameKey: 'not the same' },
    { wchProvince: 'Québec' },
    { wchBirthYear: 2001 },
    { snatch1: -49 },
    { cjBest: 62, total: 113 },
    { snatch1: undefined },
    { name: 'ANN LEE' },
    { date: '2019-01-20' },
  ])('will not delete a disputed or linked row even with a fresh digest (%j)', async (change) => {
    const { ctx, args, snapshot } = fixture();
    await ctx.db.patch(itemAt(snapshot().rows, 1)._id, change);
    const before = snapshot();
    await expect(reconcile(ctx, await args())).rejects.toThrow();
    expect(snapshot()).toEqual(before);
  });

  it.each([
    { status: 'failed' },
    { results: [] },
    { date: '2019-01-21' },
    { contentHash: 'unknown' },
    { meet: 'unrelated' },
    { results: [{ name: 'Ann Lee', age: 'Senior' }] },
  ])('rejects incomplete, unverified and stale source references (%j)', async (change) => {
    const { ctx, args, snapshot } = fixture();
    await ctx.db.patch(itemAt(snapshot().files, 0)._id, change);
    const before = snapshot();
    await expect(reconcile(ctx, await args())).rejects.toThrow();
    expect(snapshot()).toEqual(before);
  });

  it('rejects extra performances, a third event ID and repeated, foreign or oversized requests', async () => {
    const { ctx, args, pair, copy, archive, snapshot } = fixture();
    for (const editions of [[], [pair, pair], [{ ...pair, keepEventId: 'usaw' }], [{ ...pair, expectedCount: 0 }], [{ ...pair, expectedCount: 201 }]]) {
      await expect(reconcile(ctx, await args(editions))).rejects.toThrow();
    }
    const extra = await ctx.db.insert('lifting_results', copy);
    await expect(reconcile(ctx, await args())).rejects.toThrow('bounded');
    await ctx.db.delete(extra);
    const duplicate = await ctx.db.insert('wch_result_files', { ...archive, url: 'mirror' });
    await expect(reconcile(ctx, await args())).rejects.toThrow('one verified Canadian edition');
    await ctx.db.delete(duplicate);
    await ctx.db.insert('wch_result_files', { ...archive, eventId: 'wch-another', url: 'other' });
    const before = snapshot();
    await expect(reconcile(ctx, await args())).rejects.toThrow('one verified Canadian edition');
    expect(snapshot()).toEqual(before);
  });
});
