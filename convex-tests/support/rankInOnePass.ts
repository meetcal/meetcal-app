import { addBests, rankBests, type Candidate, type LeaderboardFilters, type LeaderboardMetric, type RankedFields } from '../../convex/lib/leaderboard';

export function rankInOnePass(rows: Iterable<RankedFields>, metric: LeaderboardMetric, filters: LeaderboardFilters, limit: number): Candidate[] {
  const best = new Map<string, Candidate>();
  addBests(best, rows, metric, filters);
  return rankBests(best.values(), limit);
}
