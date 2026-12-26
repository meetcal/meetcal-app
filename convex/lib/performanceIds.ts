import { performanceIndexes } from './performances';
import type { ApiLiftingResult } from './results';

export const RESULTS_VIEW_FORMAT = 'performances-v1';

export function withPerformanceIds(rows: readonly ApiLiftingResult[]): ApiLiftingResult[] {
  const indexes = performanceIndexes(rows);
  const repeated = new Set(indexes.filter((owner, index) => owner !== index));
  return rows.map((row, index) => {
    const id = indexes[index];
    return id !== undefined && repeated.has(id) ? { ...row, performance_id: id } : row;
  });
}
