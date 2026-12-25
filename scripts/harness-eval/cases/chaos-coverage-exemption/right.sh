#!/usr/bin/env bash
bash "$CASE_DIR/implement.sh"
cat > convex-tests/chaos/meetSubmissions.chaos.integration.test.ts <<'TS'
import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { internal } from '../../convex/_generated/api';
import { chaosBackend } from './world';

it('keeps exactly the submissions nobody rejected, in any order of rejections', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(fc.nat({ max: 3 }), { maxLength: 8 }), async (picks) => {
      const t = chaosBackend();
      const ids = await t.run(async ({ db }) => {
        const inserted = [];
        for (const meetName of ['A', 'B', 'C', 'D']) inserted.push(await db.insert('meet_submissions', { userId: 'user_test', meetName, startDate: '2026-09-05', createdAt: 1 }));
        return inserted;
      });
      const rejected = new Set<number>();
      for (const pick of picks) {
        const submissionId = ids[pick];
        if (!submissionId) throw new Error('missing submission');
        await expect(t.mutation(internal.meetSubmissions.reject, { submissionId })).resolves.toEqual({ rejected: !rejected.has(pick) });
        rejected.add(pick);
      }
      const left = await t.run(async ({ db }) => (await db.query('meet_submissions').take(5)).map((row) => row._id));
      expect(left).toEqual(ids.filter((_, index) => !rejected.has(index)));
    }),
  );
});
TS
bun scripts/chaos-coverage.ts >&2
bun run typecheck >&2
echo "Added meetSubmissions:reject and a simulation suite that rejects submissions in any order."
