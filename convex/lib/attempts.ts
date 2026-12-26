export function attemptsOf(row: Record<'snatch1' | 'snatch2' | 'snatch3' | 'cj1' | 'cj2' | 'cj3', number | null>): number[] {
  return [row.snatch1, row.snatch2, row.snatch3, row.cj1, row.cj2, row.cj3].map((weight) => weight ?? 0);
}

export type AttemptCounts = { taken: number; made: number };

export function attemptCounts(attempts: readonly number[]): AttemptCounts {
  let taken = 0;
  let made = 0;
  for (const attempt of attempts) {
    if (attempt === 0 || !Number.isFinite(attempt)) continue;
    taken += 1;
    if (attempt > 0) made += 1;
  }
  return { taken, made };
}
