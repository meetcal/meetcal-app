export interface WrappedStats {
  totalWeightLifted: number;
  totalMeets: number;
  attemptsTaken: number;
  makePercentage: number | null;
  bestSnatch: number;
  bestCleanJerk: number;
  bestTotal: number;
  averageTotal: number;
  topMeet: string | null;
  improvementFromFirst: number | null;
  consecutiveMakes: number;
  favoriteAttempt: string;
  yearRank: string;
}
