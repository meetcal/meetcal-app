import * as Effect from 'effect/Effect';

import { promised } from '@/lib/effects';
import { isRecord } from '@/lib/is-record';
import { arrayOf, finiteNumber } from './cached-shapes';
import { createMutableResource } from '@/lib/data/mutable-resource';
import { OFFLINE_CACHE_KEYS, offlineCopy, offlineCopySaved } from './offline-cache';
import { intlRankingsTagged, type ApiIntlRankingRow } from '@/lib/api/reference-api';
import { NothingDownloaded, resourceEntry, taggedReadOnline, untagged } from './tagged-read';

export type IntlRanking = {
  meet: string;
  ranking: number;
  name: string;
  weightClass: string;
  total: number;
  percentA: number;
  gender: 'Men' | 'Women';
  ageCategory: 'Senior' | 'Junior' | 'Youth' | 'U17' | 'U15' | 'University';
};

const INTL_GENDERS: ReadonlySet<string> = new Set<IntlRanking['gender']>(['Men', 'Women']);
const INTL_AGE_CATEGORIES: ReadonlySet<string> = new Set<IntlRanking['ageCategory']>([
  'Senior',
  'Junior',
  'Youth',
  'U17',
  'U15',
  'University',
]);

function isIntlGender(value: string): value is IntlRanking['gender'] {
  return INTL_GENDERS.has(value);
}

function isIntlAgeCategory(value: string): value is IntlRanking['ageCategory'] {
  return INTL_AGE_CATEGORIES.has(value);
}

function toIntlRanking(row: Readonly<ApiIntlRankingRow>): IntlRanking | null {
  const { meet, ranking, name, weight_class, total, percent_a, gender, age_category } = row;
  if (!meet || !name || !weight_class) return null;
  if (ranking == null || total == null || percent_a == null) return null;
  if (!gender || !isIntlGender(gender)) return null;
  if (!age_category || !isIntlAgeCategory(age_category)) return null;
  return {
    meet,
    ranking,
    name,
    weightClass: weight_class,
    total,
    percentA: percent_a,
    gender,
    ageCategory: age_category,
  };
}

const readIntlRankings = arrayOf((value): IntlRanking | undefined => {
  if (!isRecord(value)) return undefined;
  const { meet, name, weightClass, gender, ageCategory } = value;
  const ranking = finiteNumber(value.ranking);
  const total = finiteNumber(value.total);
  const percentA = finiteNumber(value.percentA);
  if (typeof meet !== 'string' || typeof name !== 'string' || typeof weightClass !== 'string') return undefined;
  if (ranking === null || total === null || percentA === null) return undefined;
  if (typeof gender !== 'string' || !isIntlGender(gender)) return undefined;
  if (typeof ageCategory !== 'string' || !isIntlAgeCategory(ageCategory)) return undefined;
  return { meet, ranking, name, weightClass, total, percentA, gender, ageCategory };
});

const latestIntlRankings = (knownTag: string | null) => taggedReadOnline(intlRankingsTagged(knownTag), toIntlRankings);

function toIntlRankings(rows: readonly Readonly<ApiIntlRankingRow>[]): IntlRanking[] {
  const rankings: IntlRanking[] = [];
  for (const row of rows) {
    const ranking = toIntlRanking(row);
    if (ranking) rankings.push(ranking);
  }
  return rankings;
}

function isIntlRankingsEmpty(rankings: readonly IntlRanking[]): boolean {
  return rankings.length === 0;
}

const intlRankingsDownloaded = Effect.gen(function* () {
  const rankings = yield* untagged(latestIntlRankings(null), '/data/intl-rankings');
  if (isIntlRankingsEmpty(rankings)) {
    return yield* new NothingDownloaded({ message: 'International rankings download returned no rows' });
  }
  yield* offlineCopySaved(OFFLINE_CACHE_KEYS.intlRankings, rankings);
});

export function downloadIntlRankingsForOffline(): Promise<void> {
  return promised(intlRankingsDownloaded);
}

export const intlRankingsResource = createMutableResource<IntlRanking[], []>({
  getKey: () => OFFLINE_CACHE_KEYS.intlRankings,
  loadCached: () => offlineCopy(OFFLINE_CACHE_KEYS.intlRankings, readIntlRankings).pipe(Effect.map(resourceEntry)),
  source: {
    kind: 'tagged',
    fetch: latestIntlRankings,
    persist: (data, tag) =>
      isIntlRankingsEmpty(data)
        ? Effect.succeed(null)
        : offlineCopySaved(OFFLINE_CACHE_KEYS.intlRankings, data, tag).pipe(Effect.map(resourceEntry)),
  },
});
