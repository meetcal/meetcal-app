import { formatRate } from '@/lib/athlete-result-display';
import { MISSING_REFERENCE_VALUE } from '@/lib/reference-values';
import type { ApiWrappedStats } from '@/lib/api/wrapped-api';
import type { WrappedStats } from '@/types/wrapped';

const ORDINALS = { 1: '1st', 2: '2nd', 3: '3rd' } as const;

export function toWrappedStats(stats: ApiWrappedStats): WrappedStats {
  return {
    totalWeightLifted: stats.totalWeightLifted,
    totalMeets: stats.totalMeets,
    makePercentage: stats.attemptsTaken === 0 ? null : stats.makePercentage,
    bestSnatch: stats.bestSnatch,
    bestCleanJerk: stats.bestCleanJerk,
    bestTotal: stats.bestTotal,
    averageTotal: stats.averageTotal,
    topMeet: stats.topMeet ?? 'N/A',
    improvementFromFirst: stats.improvementFromFirst,
    consecutiveMakes: stats.longestMakeStreak,
    favoriteAttempt: stats.favoriteAttempt === null ? MISSING_REFERENCE_VALUE : ORDINALS[stats.favoriteAttempt],
    yearRank: stats.yearRank,
  };
}

export function formatImprovement(improvement: number | null): string | null {
  if (improvement === null) return null;
  if (improvement > 0) return `+${improvement}kg`;
  if (improvement < 0) return `${improvement}kg`;
  return 'Steady';
}

export function buildWrappedShareText(stats: WrappedStats, year: number): string {
  return [
    `My ${year} Weightlifting Wrapped!`,
    '',
    `Total Weight Lifted: ${stats.totalWeightLifted.toLocaleString()}kg`,
    `Make Percentage: ${formatRate(stats.makePercentage)}`,
    `Best Total of ${year}: ${stats.bestTotal}kg`,
    `Best Snatch of ${year}: ${stats.bestSnatch}kg`,
    `Best Clean & Jerk of ${year}: ${stats.bestCleanJerk}kg`,
    `Competed in ${stats.totalMeets} meets`,
    `Status: ${stats.yearRank}`,
    '',
    '#WeightliftingWrapped',
  ].join('\n');
}
