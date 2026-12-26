import * as Effect from 'effect/Effect';

import { promised } from '@/lib/effects';
import { readQualifyingTotalCategories, readQualifyingTotalsData } from './cached-shapes';
import { createMutableResource } from '@/lib/data/mutable-resource';
import { boundedCacheEntry, boundedCacheEntryWritten, OFFLINE_CACHE_KEYS, offlineCopy, offlineCopySaved } from './offline-cache';
import {
  qualifyingTotalCategories,
  qualifyingTotalsTagged,
  type ApiQualifyingTotalCategory,
  type ApiQualifyingTotalRow,
} from '@/lib/api/reference-api';
import { networkRequired, newestOffline, NothingDownloaded, resourceEntry, taggedReadOnline, untagged } from './tagged-read';

export type QualifyingTotalsData = {
  [eventName: string]: {
    [ageCategory: string]: {
      Men: { [weightClass: string]: number };
      Women: { [weightClass: string]: number };
    };
  };
};

const downloadedTotals = offlineCopy(OFFLINE_CACHE_KEYS.qualifyingTotals, readQualifyingTotalsData).pipe(Effect.map(resourceEntry));

const latestQualifyingTotals = (knownTag: string | null) => taggedReadOnline(qualifyingTotalsTagged(knownTag), mapQualifyingTotals);

function mapQualifyingTotals(rows: readonly Readonly<ApiQualifyingTotalRow>[]): QualifyingTotalsData {
  const result: QualifyingTotalsData = {};
  rows.forEach((row) => {
    const e = row.event_name;
    const a = row.age_category;
    const g = row.gender;
    const w = row.weight_class;
    if (typeof e !== 'string' || typeof a !== 'string' || typeof w !== 'string') return;
    if (g !== 'Men' && g !== 'Women') return;
    if (typeof row.qualifying_total !== 'number') return;
    if (!result[e]) result[e] = {};
    if (!result[e][a]) result[e][a] = { Men: {}, Women: {} };
    result[e][a][g][w] = row.qualifying_total;
  });

  return result;
}

export const EMPTY_QUALIFYING_TOTALS: QualifyingTotalsData = {};

function isQualifyingTotalsDataEmpty(data: QualifyingTotalsData): boolean {
  return Object.keys(data).length === 0;
}

const qualifyingTotalsDownloaded = Effect.gen(function* () {
  const data = yield* untagged(latestQualifyingTotals(null), '/data/qualifying-totals');
  if (isQualifyingTotalsDataEmpty(data)) {
    return yield* new NothingDownloaded({ message: 'Qualifying totals download returned no rows' });
  }
  yield* offlineCopySaved(OFFLINE_CACHE_KEYS.qualifyingTotals, data);
});

export function downloadQualifyingTotalsForOffline(): Promise<void> {
  return promised(qualifyingTotalsDownloaded);
}

export const qualifyingTotalsResource = createMutableResource<
  QualifyingTotalsData,
  []
>({
  getKey: () => OFFLINE_CACHE_KEYS.qualifyingTotals,
  loadCached: () => downloadedTotals,
  source: {
    kind: 'tagged',
    fetch: latestQualifyingTotals,
    persist: (data, tag) =>
      isQualifyingTotalsDataEmpty(data)
        ? Effect.succeed(null)
        : offlineCopySaved(OFFLINE_CACHE_KEYS.qualifyingTotals, data, tag).pipe(Effect.map(resourceEntry)),
  },
});

const MAX_BROWSED_QUALIFYING_EVENTS = 8;

export type QualifyingTotalCategories = {
  events: string[];
  ageGroupsByEvent: Record<string, string[]>;
};

const downloadedEventTotals = (event: string) =>
  downloadedTotals.pipe(
    Effect.map((whole) => {
      const totals = whole?.data[event];
      return totals ? { data: { [event]: totals }, lastUpdatedAt: whole.lastUpdatedAt } : null;
    }),
  );

export const qualifyingTotalsForEventResource = createMutableResource<QualifyingTotalsData, [string]>({
  getKey: (event) => `${OFFLINE_CACHE_KEYS.qualifyingTotalsBrowse}:${event}`,
  loadCached: (event) =>
    newestOffline(
      downloadedEventTotals(event),
      boundedCacheEntry(OFFLINE_CACHE_KEYS.qualifyingTotalsBrowse, event, readQualifyingTotalsData),
    ),
  source: {
    kind: 'tagged',
    fetch: (knownTag, event) => taggedReadOnline(qualifyingTotalsTagged(knownTag, { event }), mapQualifyingTotals),
    persist: (data, tag, event) =>
      isQualifyingTotalsDataEmpty(data)
        ? Effect.succeed(null)
        : boundedCacheEntryWritten(OFFLINE_CACHE_KEYS.qualifyingTotalsBrowse, event, data, MAX_BROWSED_QUALIFYING_EVENTS, tag),
  },
});

export function categoriesFromRows(rows: readonly Readonly<ApiQualifyingTotalCategory>[]): QualifyingTotalCategories {
  const ageGroupsByEvent: Record<string, string[]> = {};
  for (const { event_name, age_category } of rows) {
    const ageGroups = (ageGroupsByEvent[event_name] ??= []);
    if (!ageGroups.includes(age_category)) ageGroups.push(age_category);
  }
  return { events: Object.keys(ageGroupsByEvent), ageGroupsByEvent };
}

export function categoriesFromTotals(data: QualifyingTotalsData): QualifyingTotalCategories {
  const ageGroupsByEvent: Record<string, string[]> = {};
  for (const [event, ageGroups] of Object.entries(data)) ageGroupsByEvent[event] = Object.keys(ageGroups);
  return { events: Object.keys(ageGroupsByEvent), ageGroupsByEvent };
}

const downloadedCategories = downloadedTotals.pipe(
  Effect.map((whole) =>
    whole && !isQualifyingTotalsDataEmpty(whole.data)
      ? { data: categoriesFromTotals(whole.data), lastUpdatedAt: whole.lastUpdatedAt }
      : null,
  ),
);

const browsedCategories = offlineCopy(OFFLINE_CACHE_KEYS.qualifyingTotalCategories, readQualifyingTotalCategories).pipe(
  Effect.map(resourceEntry),
);

export const qualifyingTotalCategoriesResource = createMutableResource<QualifyingTotalCategories, []>({
  getKey: () => OFFLINE_CACHE_KEYS.qualifyingTotalCategories,
  loadCached: () => newestOffline(downloadedCategories, browsedCategories),
  source: {
    kind: 'plain',
    fetch: () => networkRequired.pipe(Effect.andThen(qualifyingTotalCategories), Effect.map(categoriesFromRows)),
    persist: (data) =>
      data.events.length === 0
        ? Effect.succeed(null)
        : offlineCopySaved(OFFLINE_CACHE_KEYS.qualifyingTotalCategories, data).pipe(Effect.map(resourceEntry)),
  },
});
