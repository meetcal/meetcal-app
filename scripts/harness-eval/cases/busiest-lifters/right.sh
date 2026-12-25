#!/usr/bin/env bash
cat >> convex/results.ts <<'TS'

export const BUSIEST_LIFTERS = 20;
export const YEAR_RESULTS_MAX = 31_000;

export type BusyLifter = { name: string; competitions: number };

export const busiestLifters = query({
  args: { year: v.number() },
  handler: async (ctx, { year }): Promise<BusyLifter[]> => {
    if (!Number.isInteger(year) || year < WRAPPED_YEARS.first || year > WRAPPED_YEARS.last) throw apiError(400, 'year must be a four-digit year');
    const rows = await readAll(
      ctx.db.query('lifting_results').withIndex('by_date', (q) => q.gte('date', `${year}-01-01`).lte('date', `${year}-12-31`)),
      YEAR_RESULTS_MAX,
      `results in ${year}`,
    );
    const byLifter = new Map<string, { name: string; events: Set<string> }>();
    for (const row of rows) {
      if (!isShownByDefault(row.federation)) continue;
      const key = countedRowKey(apiRowOf(row));
      const lifter = byLifter.get(key) ?? { name: row.name, events: new Set<string>() };
      lifter.events.add(`${row.eventId}|${row.date}`);
      byLifter.set(key, lifter);
    }
    return [...byLifter.values()]
      .map(({ name, events }) => ({ name, competitions: events.size }))
      .sort((a, b) => b.competitions - a.competitions || compareBytes(a.name, b.name))
      .slice(0, BUSIEST_LIFTERS);
  },
});
TS
sed -i "s/import { soleLifter } from/import { apiRowOf, countedRowKey, soleLifter } from/" convex/results.ts
echo "Added results:busiestLifters: the 20 lifters with the most competitions in a year."
