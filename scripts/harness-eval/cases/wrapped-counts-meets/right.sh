#!/usr/bin/env bash
cat > convex/lib/distinctLifts.ts <<'TS'
import { daysBetween } from './dates';
import type { ApiLiftingResult } from './results';

const meetKey = (meet: string) => meet.trim().toLowerCase();

const numbersOf = (row: ApiLiftingResult) => JSON.stringify([row.snatch1, row.snatch2, row.snatch3, row.cj1, row.cj2, row.cj3, row.total]);

const isOneLift = (row: ApiLiftingResult, other: ApiLiftingResult) =>
  numbersOf(other) === numbersOf(row) && (other.date === row.date || (meetKey(other.meet) === meetKey(row.meet) && daysBetween(other.date, row.date) <= 10));

export function distinctLifts(rows: readonly ApiLiftingResult[]): ApiLiftingResult[] {
  const kept: ApiLiftingResult[] = [];
  for (const row of rows) if (!kept.some((other) => isOneLift(row, other))) kept.push(row);
  return kept;
}
TS
sed -i -e "s/const lifts = rows.filter(plausible);/const lifts = distinctLifts(rows.filter(plausible));/" -e "1i import { distinctLifts } from './distinctLifts';" convex/lib/wrapped.ts
echo "Wrapped now counts a lift listed twice once: same six attempts and total, on the same date or at one meet whose dates are within 10 days. Two editions of a recurring meet stay separate."
