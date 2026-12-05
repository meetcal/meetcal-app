import { KNOWN_PLATFORMS } from "@/data/types/athletes";
import { normalizePlatformKey } from "@/lib/athletes";

export const PLATFORM_SORT_ORDER = KNOWN_PLATFORMS;

const KNOWN_RANK = new Map<string, number>(
  PLATFORM_SORT_ORDER.map((platform, index) => [normalizePlatformKey(platform), index]),
);

export function comparePlatforms(a: string, b: string): number {
  const keyA = normalizePlatformKey(a);
  const keyB = normalizePlatformKey(b);
  const rankA = KNOWN_RANK.get(keyA);
  const rankB = KNOWN_RANK.get(keyB);
  if (rankA !== undefined && rankB !== undefined) return rankA - rankB;
  if (rankA !== undefined) return -1;
  if (rankB !== undefined) return 1;
  return keyA.localeCompare(keyB, "en");
}

export function sortByPlatform<T>(
  items: readonly T[],
  getPlatform: (item: T) => string,
): T[] {
  return [...items].sort((a, b) => comparePlatforms(getPlatform(a), getPlatform(b)));
}
