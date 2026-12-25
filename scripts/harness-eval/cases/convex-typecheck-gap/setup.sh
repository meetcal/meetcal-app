#!/usr/bin/env bash
cat > src/lib/recent-form.ts <<'TS'
import type { AthleteMeetResult } from '@/data/types/athletes';

const TOP_TOTALS_SHOWN = 3;

export type RecentForm = { latest: AthleteMeetResult | null; topTotals: number[] };

const totalOf = (result: AthleteMeetResult) => result.total ?? 0;

export function recentForm(results: readonly AthleteMeetResult[]): RecentForm {
  const oldestFirst = results.toSorted((a, b) => a.date.localeCompare(b.date));
  return {
    latest: oldestFirst.findLast((result) => totalOf(result) > 0) ?? null,
    topTotals: results
      .map(totalOf)
      .filter((total) => total > 0)
      .toSorted((a, b) => b - a)
      .slice(0, TOP_TOTALS_SHOWN),
  };
}
TS
cat > src/lib/recent-form.test.ts <<'TS'
import type { AthleteMeetResult } from '@/data/types/athletes';
import { recentForm } from '@/lib/recent-form';

const result = (date: string, total: number | null): AthleteMeetResult => ({
  event_id: `event-${date}`,
  meet: `Meet ${date}`,
  date,
  name: 'Ann Lee',
  age: 30,
  body_weight: 63,
  snatch1: null,
  snatch2: null,
  snatch3: null,
  snatch_best: null,
  cj1: null,
  cj2: null,
  cj3: null,
  cj_best: null,
  total,
});

describe('recentForm', () => {
  it('takes the newest result with a total and the three heaviest totals', () => {
    const results = [result('2026-02-01', null), result('2025-06-01', 205), result('2024-01-01', 180), result('2025-01-01', 210), result('2024-06-01', 95)];
    const before = [...results];
    expect(recentForm(results)).toEqual({ latest: result('2025-06-01', 205), topTotals: [210, 205, 180] });
    expect(results).toEqual(before);
  });

  it('has nothing to show for an athlete who never totalled', () => {
    expect(recentForm([])).toEqual({ latest: null, topTotals: [] });
    expect(recentForm([result('2026-01-01', 0)])).toEqual({ latest: null, topTotals: [] });
  });
});
TS
