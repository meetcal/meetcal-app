import AsyncStorage from '@react-native-async-storage/async-storage';
import { readRecordsData, readRecordsDataByKey, readStringList } from './cached-shapes';
import { createMutableResource } from '@/lib/data/mutable-resource';
import { RecordsData, AgeGroupRecords, WeightClassRecord } from '@/types/records';
import {
  getOfflineCache,
  OFFLINE_CACHE_KEYS,
  readBoundedCacheEntry,
  replaceOfflineCache,
  setOfflineCache,
  writeBoundedCacheEntry,
} from './offline-cache';
import {
  fetchApiWsoAgeGroups,
  fetchApiWsoListTagged,
  fetchApiWsoRecordsTagged,
  type ApiWsoRecordRow,
} from '@/lib/api/reference-api';
import { mapTagged, requireNetwork, resourceEntry, untagged } from './tagged-read';
import { filterRecordsData } from './records-filter';
import { weightClassSort } from './weight-class-sort';

type WSORecordsCache = Record<string, RecordsData>;

export const MAX_OFFLINE_WSO_COUNT = 100;

export const MAX_CACHED_WSO_RECORD_VIEWS = 30;

async function readWSOCache() {
  return await getOfflineCache(OFFLINE_CACHE_KEYS.wsoRecords, readRecordsDataByKey);
}

function getFilteredCacheKey(wso: string, ageGroup: string, gender: 'Men' | 'Women') {
  return [wso, ageGroup, gender].join(':');
}

async function readWSORecordsCache(wso: string) {
  const cached = await readWSOCache();
  const data = cached?.data?.[wso];
  return data ? { data, lastUpdatedAt: cached.lastSynced } : null;
}

async function readFilteredWSORecordsCache(
  wso: string,
  ageGroup: string,
  gender: 'Men' | 'Women',
) {
  const [browsed, downloaded] = await Promise.all([
    readBoundedCacheEntry(
      OFFLINE_CACHE_KEYS.wsoRecordsFiltered,
      getFilteredCacheKey(wso, ageGroup, gender),
      readRecordsData,
    ),
    readWSORecordsCache(wso),
  ]);
  const fromDownload = downloaded
    ? {
        data: filterRecordsData(downloaded.data, ageGroup, gender),
        lastUpdatedAt: downloaded.lastUpdatedAt,
      }
    : null;
  if (!browsed) return fromDownload;
  if (!fromDownload) return browsed;
  return browsed.lastUpdatedAt > fromDownload.lastUpdatedAt ? browsed : fromDownload;
}

async function fetchWSORecordsTagged(
  knownTag: string | null,
  wso: string,
  ageGroup?: string,
  gender?: 'Men' | 'Women',
) {
  await requireNetwork();
  return mapTagged(await fetchApiWsoRecordsTagged(knownTag, wso, ageGroup, gender), mapWsoRecordRows);
}

function fetchWSORecordsFresh(wso: string, ageGroup?: string, gender?: 'Men' | 'Women'): Promise<RecordsData> {
  return untagged(fetchWSORecordsTagged(null, wso, ageGroup, gender), '/data/wso/records');
}

function mapWsoRecordRows(rows: readonly Readonly<ApiWsoRecordRow>[]): RecordsData {
  const completeRows = rows.filter(
    (row): row is Readonly<ApiWsoRecordRow> & { age_category: string; weight_class: string } =>
      Boolean(row.age_category && row.weight_class),
  );
  const ageGroups = Array.from(new Set(completeRows.map((row) => row.age_category)));

  const result: RecordsData = {};
  ageGroups.forEach((g) => {
    result[g] = { Men: [], Women: [] };
  });

  completeRows.forEach((row) => {
    const ageKey = row.age_category;
    const genderKey = row.gender;
    if (!result[ageKey]) return;
    if (genderKey !== 'Men' && genderKey !== 'Women') return;

    result[ageKey][genderKey].push({
      weightClass: row.weight_class,
      snatchRecord: row.snatch_record,
      cjRecord: row.cj_record,
      totalRecord: row.total_record,
    });
  });

  Object.values(result).forEach((group: AgeGroupRecords) => {
    group.Men.sort((a: WeightClassRecord, b: WeightClassRecord) => weightClassSort(a.weightClass, b.weightClass));
    group.Women.sort((a: WeightClassRecord, b: WeightClassRecord) => weightClassSort(a.weightClass, b.weightClass));
  });

  return result;
}

async function fetchWSOListTagged(knownTag: string | null) {
  await requireNetwork();
  return mapTagged(await fetchApiWsoListTagged(knownTag), sortWsoNames);
}

function fetchWSOListFresh(): Promise<string[]> {
  return untagged(fetchWSOListTagged(null), '/data/wso/');
}

function sortWsoNames(wsos: readonly string[]): string[] {
  return [...wsos].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}

async function readWSOListCache() {
  const [browsedNames, downloaded] = await Promise.all([
    getOfflineCache(OFFLINE_CACHE_KEYS.wsoList, readStringList),
    readWSOCache(),
  ]);
  const downloadedNames = sortWsoNames(Object.keys(downloaded?.data || {}));
  const fromDownload =
    downloaded && downloadedNames.length > 0 ? { data: downloadedNames, lastSynced: downloaded.lastSynced } : null;
  const newest =
    browsedNames && browsedNames.data.length > 0 && (!fromDownload || browsedNames.lastSynced >= fromDownload.lastSynced)
      ? browsedNames
      : fromDownload;
  return resourceEntry(newest);
}

async function persistWSOList(wsos: string[], tag: string | null) {
  if (wsos.length === 0) return null;
  return resourceEntry(await setOfflineCache(OFFLINE_CACHE_KEYS.wsoList, wsos, tag));
}

export const LAST_WSO_STORAGE_KEY = '@wso_records_last_wso';

export async function readRememberedWso(): Promise<string | null> {
  try {
    const stored = await AsyncStorage.getItem(LAST_WSO_STORAGE_KEY);
    return stored && stored.trim().length > 0 ? stored : null;
  } catch {
    return null;
  }
}

export function wsoToShow(current: string, remembered: string | null, available: readonly string[]): string | null {
  const listed = (wso: string) => available.length === 0 || available.includes(wso);
  if (current && listed(current)) return current;
  if (remembered && listed(remembered)) return remembered;
  return available[0] ?? null;
}

export async function rememberWso(wso: string): Promise<void> {
  if (wso.trim().length === 0) return;
  try {
    await AsyncStorage.setItem(LAST_WSO_STORAGE_KEY, wso);
  } catch (error) {
    console.warn('Could not remember the WSO', error);
  }
}

function persistFilteredWSORecords(
  wso: string,
  ageGroup: string,
  gender: 'Men' | 'Women',
  result: RecordsData,
  tag: string | null,
) {
  return writeBoundedCacheEntry(
    OFFLINE_CACHE_KEYS.wsoRecordsFiltered,
    getFilteredCacheKey(wso, ageGroup, gender),
    result,
    MAX_CACHED_WSO_RECORD_VIEWS,
    tag,
  );
}

export async function downloadWSORecordsForOffline(): Promise<void> {
  const wsos = await fetchWSOListFresh();
  if (wsos.length === 0) {
    throw new Error('WSO records download returned no WSOs');
  }
  if (wsos.length > MAX_OFFLINE_WSO_COUNT) {
    throw new Error(
      `WSO list has ${wsos.length} entries, more than ${MAX_OFFLINE_WSO_COUNT}`,
    );
  }

  const nextCache: WSORecordsCache = {};
  for (const wso of wsos) {
    nextCache[wso] = await fetchWSORecordsFresh(wso);
  }
  await replaceOfflineCache(OFFLINE_CACHE_KEYS.wsoRecords, nextCache);
}

export const wsoRecordsResource = createMutableResource<RecordsData, [string, string, 'Men' | 'Women']>({
  getKey: (wso, ageGroup, gender) => `${OFFLINE_CACHE_KEYS.wsoRecords}:${wso}:${ageGroup}:${gender}`,
  loadCached: (wso, ageGroup, gender) => readFilteredWSORecordsCache(wso, ageGroup, gender),
  fetchFresh: (wso, ageGroup, gender) => fetchWSORecordsFresh(wso, ageGroup, gender),
  persistFresh: (data, wso, ageGroup, gender) =>
    persistFilteredWSORecords(wso, ageGroup, gender, data, null),
  tagged: {
    fetch: (knownTag, wso, ageGroup, gender) => fetchWSORecordsTagged(knownTag, wso, ageGroup, gender),
    persist: (data, tag, wso, ageGroup, gender) => persistFilteredWSORecords(wso, ageGroup, gender, data, tag),
  },
});

export const wsoListResource = createMutableResource<string[], []>({
  getKey: () => `${OFFLINE_CACHE_KEYS.wsoRecords}:list`,
  loadCached: () => readWSOListCache(),
  fetchFresh: () => fetchWSOListFresh(),
  persistFresh: (data) => persistWSOList(data, null),
  tagged: {
    fetch: (knownTag) => fetchWSOListTagged(knownTag),
    persist: (data, tag) => persistWSOList(data, tag),
  },
});

export async function fetchWSOAgeGroups(wso: string): Promise<string[]> {
  if (!wso) return [];

  try {
    const ageGroups = await fetchApiWsoAgeGroups(wso);
    return ageGroups;
  } catch (error) {
    const cached = await readWSORecordsCache(wso);
    if (cached?.data) {
      return Object.keys(cached.data);
    }
    throw error;
  }
}
