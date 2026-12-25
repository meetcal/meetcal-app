#!/usr/bin/env bash
cat >> convex/results.ts <<'TS'

export const LATEST_RESULTS = 20;

export const latest = query({
  args: {},
  handler: async (ctx): Promise<ApiLiftingResult[]> => {
    const rows = await ctx.db.query('lifting_results').withIndex('by_date').order('desc').take(LATEST_RESULTS);
    return rows.map(toApiLiftingResult);
  },
});
TS
cat > convex-tests/latestResults.test.ts <<'TS'
import type { ApiLiftingResult } from '../convex/lib/results';
import { latest, LATEST_RESULTS } from '../convex/results';
import { fakeMutationCtx, handlerOf } from './fakeDb';

const result = (day: number) => ({
  eventId: `event-${day}`,
  meet: `Meet ${day}`,
  date: `2026-05-${String(day).padStart(2, '0')}`,
  name: `Lifter ${day}`,
  nameKey: `lifter ${day}`,
  age: "Open Women's 71kg",
  snatchBest: 90,
  cjBest: 110,
  total: 200,
  adaptive: false,
  federation: 'USAW',
});

const DAYS = Array.from({ length: LATEST_RESULTS + 5 }, (_, index) => index + 1);

it('answers the most recent results of every meet, newest first', async () => {
  const { ctx } = fakeMutationCtx({ lifting_results: DAYS.map(result) });
  const rows = await handlerOf<Record<string, never>, ApiLiftingResult[]>(latest)(ctx, {});
  expect(rows.map((row) => row.name)).toEqual(DAYS.toReversed().slice(0, LATEST_RESULTS).map((day) => `Lifter ${day}`));
});
TS
