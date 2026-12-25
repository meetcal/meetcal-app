import { readQualifyingTotalCategories, readQualifyingTotalsData } from './cached-shapes';
import { createMutableResource } from '@/lib/data/mutable-resource';
import {
  getOfflineCache,
  OFFLINE_CACHE_KEYS,
  readBoundedCacheEntry,
  replaceOfflineCache,
  setOfflineCache,
  writeBoundedCacheEntry,
} from './offline-cache';
import {
  fetchApiQualifyingTotalCategories,
  fetchApiQualifyingTotalsTagged,
  type ApiQualifyingTotalCategory,
  type ApiQualifyingTotalRow,
} from '@/lib/api/reference-api';
import type { ResourceCacheEntry } from '@/lib/data/mutable-resource';
import { mapTagged, readNewestOffline, requireNetwork, resourceEntry, untagged } from './tagged-read';


export type QualifyingTotalsData = {
  [eventName: string]: {
    [ageCategory: string]: {
      Men: { [weightClass: string]: number };
      Women: { [weightClass: string]: number };
    };
  };
};

async function readQualifyingTotalsCache() {
  const cacheKey = OFFLINE_CACHE_KEYS.qualifyingTotals;
  return resourceEntry(await getOfflineCache(cacheKey, readQualifyingTotalsData));
}

async function fetchQualifyingTotalsTagged(knownTag: string | null) {
  await requireNetwork();
  return mapTagged(await fetchApiQualifyingTotalsTagged(knownTag), mapQualifyingTotals);
}

function fetchQualifyingTotalsFresh(): Promise<QualifyingTotalsData> {
  return untagged(fetchQualifyingTotalsTagged(null), '/data/qualifying-totals');
}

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

async function persistQualifyingTotals(data: QualifyingTotalsData, tag: string | null) {
  if (isQualifyingTotalsDataEmpty(data)) return null;
  return resourceEntry(await setOfflineCache(OFFLINE_CACHE_KEYS.qualifyingTotals, data, tag));
}

export async function downloadQualifyingTotalsForOffline(): Promise<void> {
  const data = await fetchQualifyingTotalsFresh();
  if (isQualifyingTotalsDataEmpty(data)) {
    throw new Error('Qualifying totals download returned no rows');
  }
  await replaceOfflineCache(OFFLINE_CACHE_KEYS.qualifyingTotals, data);
}

export const qualifyingTotalsResource = createMutableResource<
  QualifyingTotalsData,
  []
>({
  getKey: () => OFFLINE_CACHE_KEYS.qualifyingTotals,
  loadCached: () => readQualifyingTotalsCache(),
  source: {
    kind: 'tagged',
    fetch: (knownTag) => fetchQualifyingTotalsTagged(knownTag),
    persist: (data, tag) => persistQualifyingTotals(data, tag),
  },
});

const MAX_BROWSED_QUALIFYING_EVENTS = 8;

export type QualifyingTotalCategories = {
  events: string[];
  ageGroupsByEvent: Record<string, string[]>;
};

async function readDownloadedEventTotals(event: string): Promise<ResourceCacheEntry<QualifyingTotalsData> | null> {
  const whole = await readQualifyingTotalsCache();
  const totals = whole?.data[event];
  return totals ? { data: { [event]: totals }, lastUpdatedAt: whole.lastUpdatedAt } : null;
}

function readEventTotalsCache(event: string): Promise<ResourceCacheEntry<QualifyingTotalsData> | null> {
  return readNewestOffline(
    readDownloadedEventTotals(event),
    readBoundedCacheEntry(OFFLINE_CACHE_KEYS.qualifyingTotalsBrowse, event, readQualifyingTotalsData),
  );
}

async function fetchEventTotalsTagged(knownTag: string | null, event: string) {
  await requireNetwork();
  return mapTagged(await fetchApiQualifyingTotalsTagged(knownTag, { event }), mapQualifyingTotals);
}

async function persistEventTotals(event: string, data: QualifyingTotalsData, tag: string | null) {
  if (isQualifyingTotalsDataEmpty(data)) return null;
  return writeBoundedCacheEntry(
    OFFLINE_CACHE_KEYS.qualifyingTotalsBrowse,
    event,
    data,
    MAX_BROWSED_QUALIFYING_EVENTS,
    tag,
  );
}

export const qualifyingTotalsForEventResource = createMutableResource<QualifyingTotalsData, [string]>({
  getKey: (event) => `${OFFLINE_CACHE_KEYS.qualifyingTotalsBrowse}:${event}`,
  loadCached: (event) => readEventTotalsCache(event),
  source: {
    kind: 'tagged',
    fetch: (knownTag, event) => fetchEventTotalsTagged(knownTag, event),
    persist: (data, tag, event) => persistEventTotals(event, data, tag),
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

async function readDownloadedCategories(): Promise<ResourceCacheEntry<QualifyingTotalCategories> | null> {
  const whole = await readQualifyingTotalsCache();
  if (!whole || isQualifyingTotalsDataEmpty(whole.data)) return null;
  return { data: categoriesFromTotals(whole.data), lastUpdatedAt: whole.lastUpdatedAt };
}

async function readBrowsedCategories(): Promise<ResourceCacheEntry<QualifyingTotalCategories> | null> {
  return resourceEntry(await getOfflineCache(OFFLINE_CACHE_KEYS.qualifyingTotalCategories, readQualifyingTotalCategories));
}

function readCategoriesCache(): Promise<ResourceCacheEntry<QualifyingTotalCategories> | null> {
  return readNewestOffline(readDownloadedCategories(), readBrowsedCategories());
}

async function fetchCategoriesFresh(): Promise<QualifyingTotalCategories> {
  await requireNetwork();
  return categoriesFromRows(await fetchApiQualifyingTotalCategories());
}

async function persistCategories(data: QualifyingTotalCategories) {
  if (data.events.length === 0) return null;
  return resourceEntry(await setOfflineCache(OFFLINE_CACHE_KEYS.qualifyingTotalCategories, data));
}

export const qualifyingTotalCategoriesResource = createMutableResource<QualifyingTotalCategories, []>({
  getKey: () => OFFLINE_CACHE_KEYS.qualifyingTotalCategories,
  loadCached: () => readCategoriesCache(),
  source: {
    kind: 'plain',
    fetch: () => fetchCategoriesFresh(),
    persist: (data) => persistCategories(data),
  },
});
