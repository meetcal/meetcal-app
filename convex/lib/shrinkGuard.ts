export const MAX_SHRINK_SHARE = 0.25;
export const MIN_SHRINK_ALLOWED = 20;

export type ShrinkLimit = { share: number; min: number };

export function exceedsShrink(removed: number, stored: number, limit: ShrinkLimit = { share: MAX_SHRINK_SHARE, min: MIN_SHRINK_ALLOWED }): boolean {
  return removed > Math.max(limit.min, stored * limit.share);
}

type Lifts = { snatchRecord?: number; cjRecord?: number; totalRecord?: number };

const LIFTS = ['snatchRecord', 'cjRecord', 'totalRecord'] as const;

export function liftCount(record: Lifts): number {
  return LIFTS.filter((lift) => record[lift] !== undefined).length;
}

export function clearedLifts(stored: Lifts, next: Lifts): number {
  return LIFTS.filter((lift) => stored[lift] !== undefined && next[lift] === undefined).length;
}

export const RESULT_COLUMNS = ['bodyWeight', 'snatch1', 'snatch2', 'snatch3', 'snatchBest', 'cj1', 'cj2', 'cj3', 'cjBest', 'total'] as const;

export const COLUMN_CLEAR_LIMIT: ShrinkLimit = { share: 0.5, min: 5 };

export function clearedColumns(
  updates: readonly { stored: Partial<Record<(typeof RESULT_COLUMNS)[number], number>>; next: Partial<Record<(typeof RESULT_COLUMNS)[number], number>> }[],
  limit: ShrinkLimit = COLUMN_CLEAR_LIMIT,
): string[] {
  return RESULT_COLUMNS.filter((column) => {
    const had = updates.filter(({ stored }) => stored[column] !== undefined);
    const cleared = had.filter(({ next }) => next[column] === undefined).length;
    return exceedsShrink(cleared, had.length, limit);
  });
}
