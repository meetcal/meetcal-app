import { readNationalRankings } from './cached-shapes';
import { createMutableResource } from '@/lib/data/mutable-resource';
import { boundedCacheEntry, boundedCacheEntryWritten, OFFLINE_CACHE_KEYS } from './offline-cache';
import { nationalRankingsTagged, type ApiNationalRankingRow } from '@/lib/api/reference-api';
import { taggedRead } from './tagged-read';

export type NationalRanking = {
  id: number;
  name: string;
  total: number;
  rank: number;
};

export const MAX_CACHED_RANKING_CLASSES = 24;

function mapRankings(rows: readonly Readonly<ApiNationalRankingRow>[]): NationalRanking[] {
  return rows.flatMap(({ name, total, rank }, id) => (!name || total === null || rank === null ? [] : [{ id, name, total, rank }]));
}

export const nationalRankingsResource = createMutableResource<
  NationalRanking[],
  [string]
>({
  getKey: (weightClassAge) =>
    `${OFFLINE_CACHE_KEYS.nationalRankings}:${weightClassAge}`,
  loadCached: (weightClassAge) => boundedCacheEntry(OFFLINE_CACHE_KEYS.nationalRankings, weightClassAge, readNationalRankings),
  source: {
    kind: 'tagged',
    fetch: (knownTag, weightClassAge) => taggedRead(nationalRankingsTagged(knownTag, 'USAW', weightClassAge), mapRankings),
    persist: (data, tag, weightClassAge) =>
      boundedCacheEntryWritten(OFFLINE_CACHE_KEYS.nationalRankings, weightClassAge, data, MAX_CACHED_RANKING_CLASSES, tag),
  },
});
