import { formatRate } from '@/lib/athlete-result-display';
import { formatReferenceKg, MISSING_REFERENCE_VALUE } from '@/lib/reference-values';
import { meetCount } from '@/lib/wrapped-slide-copy';
import type { ApiWrappedStats } from '@/lib/api/wrapped-api';
import type { WrappedStats } from '@/types/wrapped';

export const ATTEMPT_ORDINALS = { 1: '1st', 2: '2nd', 3: '3rd' } as const;

export function toWrappedStats(stats: ApiWrappedStats): WrappedStats {
  return {
    totalWeightLifted: stats.totalWeightLifted,
    totalMeets: stats.totalMeets,
    attemptsTaken: stats.attemptsTaken,
    makePercentage: stats.attemptsTaken === 0 ? null : stats.makePercentage,
    bestSnatch: stats.bestSnatch,
    bestCleanJerk: stats.bestCleanJerk,
    bestTotal: stats.bestTotal,
    averageTotal: stats.averageTotal,
    topMeet: stats.topMeet,
    improvementFromFirst: stats.improvementFromFirst,
    consecutiveMakes: stats.longestMakeStreak,
    favoriteAttempt: stats.favoriteAttempt === null ? MISSING_REFERENCE_VALUE : ATTEMPT_ORDINALS[stats.favoriteAttempt],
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
    `Total Weight Lifted: ${stats.attemptsTaken ? `${stats.totalWeightLifted.toLocaleString()}kg` : MISSING_REFERENCE_VALUE}`,
    `Make Percentage: ${formatRate(stats.makePercentage)}`,
    `Best Total of ${year}: ${formatReferenceKg(stats.bestTotal)}`,
    `Best Snatch of ${year}: ${formatReferenceKg(stats.bestSnatch)}`,
    `Best Clean & Jerk of ${year}: ${formatReferenceKg(stats.bestCleanJerk)}`,
    `Competed in ${meetCount(stats.totalMeets)}`,
    `Status: ${stats.yearRank}`,
    '',
    '#WeightliftingWrapped',
  ].join('\n');
}
