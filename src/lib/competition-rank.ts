export function competitionRanks(totals: readonly number[]): number[] {
  let previousTotal: number | undefined;
  let previousRank = 0;
  return totals.map((total, index) => {
    const rank = index > 0 && total === previousTotal ? previousRank : index + 1;
    previousTotal = total;
    previousRank = rank;
    return rank;
  });
}
