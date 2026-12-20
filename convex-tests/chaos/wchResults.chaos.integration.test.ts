import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { internal } from '../../convex/_generated/api';
import { WCH_FEDERATION, wchEventId } from '../../convex/lib/wch';
import { historyMismatches } from './viewOracle';
import { chaosBackend } from './world';

const meet = 'Canadian Test Open';
const date = '2026-05-03';
const eventId = wchEventId(meet, date);
const url = 'https://example.org/open.pdf';
const contentHash = 'original';
const age = "Junior Women's 58kg";

function result(name: string, best: number) {
  return {
    eventId,
    date,
    meet,
    name,
    age,
    federation: WCH_FEDERATION,
    adaptive: false,
    bodyWeight: 57.6,
    snatch1: best - 3,
    snatch2: -best,
    snatch3: best,
    snatchBest: best,
    cj1: best + 10,
    cj2: best + 15,
    cj3: -best - 17,
    cjBest: best + 15,
    total: best * 2 + 15,
  };
}

it('revalidates every pair after a preview, rolls back stale batches and keeps the original IDs and histories on retry', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(fc.integer({ min: 35, max: 85 }), { minLength: 1, maxLength: 8 }), fc.nat(), async (bests, changed) => {
      const t = chaosBackend();
      const athletes = bests.map((best, index) => {
        const first = 'Alex' + String.fromCharCode(65 + index);
        return { keeper: result(first + ' Lee', best), copy: result('Lee ' + first + ' Female', best) };
      });
      const rows = athletes.flatMap(({ keeper, copy }) => [keeper, copy]);
      const file = { eventId, date, meet, url, source: 'on', status: 'stored' as const, contentHash, results: rows.map(({ name }) => ({ name, age })) };
      await t.mutation(internal.ingest.settleWchResultFile, { file, rows, preserve: true });
      const snapshot = async () =>
        await t.run(async ({ db }) => ({
          rows: await db.query('lifting_results').take(rows.length + 1),
          refs: (await db.query('wch_result_files').unique())?.results,
        }));
      const initial = await snapshot();
      const idOf = (name: string) => {
        const row = initial.rows.find((candidate) => candidate.name === name);
        if (!row) throw new Error('missing test performance');
        return row._id;
      };
      const pairs = athletes.map(({ keeper, copy }) => ({ keep: idOf(keeper.name), keepName: keeper.name, remove: idOf(copy.name), expected: copy }));
      const files = [{ url, contentHash, pairs }];
      const remove = internal.ingest.removeWchResultCopies;
      await expect(t.mutation(remove, { files, dryRun: true })).resolves.toEqual({ verified: pairs.length, deleted: 0 });
      expect(await snapshot()).toEqual(initial);
      const pair = pairs[changed % pairs.length];
      if (!pair) throw new Error('missing test pair');
      const change = async (cj1: number) => await t.run(async ({ db }) => await db.patch(pair.remove, { cj1 }));
      await change(-pair.expected.cj1);
      const stale = await snapshot();
      await expect(t.mutation(remove, { files, dryRun: false })).rejects.toThrow('no longer match');
      expect(await snapshot()).toEqual(stale);
      await change(pair.expected.cj1);
      await expect(t.mutation(remove, { files, dryRun: false })).resolves.toEqual({ verified: pairs.length, deleted: pairs.length });
      const after = await snapshot();
      expect(after.rows.map((row) => row._id)).toEqual(pairs.map((entry) => entry.keep));
      expect(after.refs).toEqual(pairs.map((entry) => ({ name: entry.keepName, age })));
      expect(await historyMismatches(t)).toEqual([]);
      await expect(t.mutation(remove, { files, dryRun: false })).rejects.toThrow('no longer match');
      expect(await snapshot()).toEqual(after);
    }),
  );
});
