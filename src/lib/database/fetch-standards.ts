import * as Effect from 'effect/Effect';

import { promised } from '@/lib/effects';
import { readStandardsData } from './cached-shapes';
import { createMutableResource } from '@/lib/data/mutable-resource';
import { StandardsData } from '@/types/standards';
import { OFFLINE_CACHE_KEYS, offlineCopy, offlineCopySaved } from './offline-cache';
import { standardsTagged, type ApiStandardRow } from '@/lib/api/reference-api';
import { NothingDownloaded, resourceEntry, taggedReadOnline, untagged } from './tagged-read';

type CompleteStandardsRow = Readonly<ApiStandardRow> & {
  age_category: string;
  gender: string;
  weight_class: string;
};

function isCompleteStandardsRow(row: Readonly<ApiStandardRow>): row is CompleteStandardsRow {
  return Boolean(row.age_category && row.gender && row.weight_class);
}

function mapRows(rows: readonly CompleteStandardsRow[]): StandardsData {
  const result: StandardsData = {
    u15: { men: [], women: [] },
    youth: { men: [], women: [] },
    junior: { men: [], women: [] },
    senior: { men: [], women: [] },
  };

  rows.forEach((row) => {
    const ageKey = row.age_category.toLowerCase() as keyof StandardsData;
    const genderKey = row.gender.toLowerCase();
    if (genderKey !== 'men' && genderKey !== 'women') return;
    if (!result[ageKey] || !result[ageKey][genderKey]) return;
    result[ageKey][genderKey].push({
      weightClass: row.weight_class,
      a: row.standard_a,
      b: row.standard_b,
    });
  });

  return result;
}

const latestStandards = (knownTag: string | null) =>
  taggedReadOnline(standardsTagged(knownTag), (rows) => mapRows(rows.filter(isCompleteStandardsRow)));

function isStandardsDataEmpty(data: StandardsData): boolean {
  return Object.values(data).every((group) => (group.men?.length ?? 0) + (group.women?.length ?? 0) === 0);
}

const standardsDownloaded = Effect.gen(function* () {
  const data = yield* untagged(latestStandards(null), '/data/standards');
  if (isStandardsDataEmpty(data)) {
    return yield* new NothingDownloaded({ message: 'Standards download returned no rows' });
  }
  yield* offlineCopySaved(OFFLINE_CACHE_KEYS.standards, data);
});

export function downloadStandardsForOffline(): Promise<void> {
  return promised(standardsDownloaded);
}

export const standardsResource = createMutableResource<StandardsData, []>({
  getKey: () => OFFLINE_CACHE_KEYS.standards,
  loadCached: () => offlineCopy(OFFLINE_CACHE_KEYS.standards, readStandardsData).pipe(Effect.map(resourceEntry)),
  source: {
    kind: 'tagged',
    fetch: latestStandards,
    persist: (data, tag) =>
      isStandardsDataEmpty(data)
        ? Effect.succeed(null)
        : offlineCopySaved(OFFLINE_CACHE_KEYS.standards, data, tag).pipe(Effect.map(resourceEntry)),
  },
});
