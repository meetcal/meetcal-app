import { readRecordsData, readRecordsDataByKey } from './cached-shapes';
import { createMutableResource } from '@/lib/data/mutable-resource';
import { RecordsData } from '@/types/records';
import {
  getOfflineCache,
  OFFLINE_CACHE_KEYS,
  readBoundedCacheEntry,
  readBoundedCacheKeys,
  setOfflineCache,
  writeBoundedCacheEntry,
} from './offline-cache';
import {
  fetchApiRecordCategories,
  fetchApiRecords,
  fetchApiRecordsTagged,
  type ApiRecordRow,
} from '@/lib/api/reference-api';
import { mapTagged, readNewestOffline, requireNetwork } from './tagged-read';

type RecordsCache = Record<string, RecordsData>;

const MAX_BROWSED_RECORD_FEDERATIONS = 8;

export const DEFAULT_RECORD_FEDERATION = 'USAW';

type CompleteRecordsRow = Readonly<ApiRecordRow> & {
  age_category: string;
  gender: string;
  weight_class: string;
  record_type: string;
};

function isCompleteRecordsRow(row: Readonly<ApiRecordRow>): row is CompleteRecordsRow {
  return Boolean(row.age_category && row.gender && row.weight_class && row.record_type);
}

function mapRowsToRecordsData(rows: readonly CompleteRecordsRow[]): RecordsData {
  const result: RecordsData = {};

  rows.forEach((row) => {
    const ageKey = row.age_category;
    if (!result[ageKey]) {
      result[ageKey] = { Men: [], Women: [] };
    }

    const genderProp = row.gender.toLowerCase() === 'men' ? 'Men' : 'Women';
    result[ageKey][genderProp].push({
      weightClass: row.weight_class,
      snatchRecord: row.snatch_record,
      cjRecord: row.cj_record,
      totalRecord: row.total_record,
    });
  });

  return result;
}

async function readRecordsCache() {
  return await getOfflineCache(OFFLINE_CACHE_KEYS.records, readRecordsDataByKey);
}

async function readDownloadedFederationRecords(federation: string) {
  const downloaded = await readRecordsCache();
  const data = downloaded?.data[federation];
  return data ? { data, lastUpdatedAt: downloaded.lastSynced } : null;
}

function readFederationRecordsCache(federation: string) {
  return readNewestOffline(
    readDownloadedFederationRecords(federation),
    readBoundedCacheEntry(OFFLINE_CACHE_KEYS.recordsBrowse, federation, readRecordsData),
  );
}

async function fetchRecordsTagged(knownTag: string | null, federation: string) {
  await requireNetwork();
  return mapTagged(await fetchApiRecordsTagged(knownTag, { federation }), (rows) =>
    mapRowsToRecordsData(rows.filter(isCompleteRecordsRow).filter((row) => row.record_type === federation)),
  );
}

function persistFederationRecords(federation: string, result: RecordsData, tag: string | null) {
  return writeBoundedCacheEntry(
    OFFLINE_CACHE_KEYS.recordsBrowse,
    federation,
    result,
    MAX_BROWSED_RECORD_FEDERATIONS,
    tag,
  );
}

export async function downloadRecordsForOffline(): Promise<void> {
  await requireNetwork();

  const rowsByFederation = new Map<string, CompleteRecordsRow[]>();
  for (const row of await fetchApiRecords()) {
    if (!isCompleteRecordsRow(row)) continue;
    const rows = rowsByFederation.get(row.record_type);
    if (rows) {
      rows.push(row);
    } else {
      rowsByFederation.set(row.record_type, [row]);
    }
  }
  if (rowsByFederation.size === 0) {
    throw new Error('Records download returned no federations');
  }

  const nextCache: RecordsCache = {};
  for (const [federation, rows] of rowsByFederation) {
    nextCache[federation] = mapRowsToRecordsData(rows);
  }
  await setOfflineCache(OFFLINE_CACHE_KEYS.records, nextCache);
}

export const federationRecordsResource = createMutableResource<
  RecordsData,
  [string]
>({
  getKey: (federation) => `${OFFLINE_CACHE_KEYS.records}:${federation}`,
  loadCached: (federation) => readFederationRecordsCache(federation),
  source: {
    kind: 'tagged',
    fetch: (knownTag, federation) => fetchRecordsTagged(knownTag, federation),
    persist: (data, tag, federation) => persistFederationRecords(federation, data, tag),
  },
});

export async function fetchAgeGroups(federation: string): Promise<string[]> {
  if (!federation) return [];

  try {
    await requireNetwork();
    const categories = await fetchApiRecordCategories();
    const ageGroups = new Set(
      categories.filter((category) => category.record_type === federation).map((category) => category.age_category),
    );
    return [...ageGroups];
  } catch (error) {
    const cached = await readFederationRecordsCache(federation);
    if (cached?.data) {
      return Object.keys(cached.data);
    }
    console.error(`Error fetching age groups for ${federation}:`, error);
    throw error;
  }
}

function sortRecordFederations(federations: Iterable<string>): string[] {
  return [...new Set(federations)].sort((a, b) => {
    if (a === b) return 0;
    if (a === DEFAULT_RECORD_FEDERATION) return -1;
    if (b === DEFAULT_RECORD_FEDERATION) return 1;
    return a.localeCompare(b);
  });
}

export async function fetchRecordFederations(): Promise<string[]> {
  try {
    await requireNetwork();
    const federations = new Set<string>();
    for (const category of await fetchApiRecordCategories()) federations.add(category.record_type);
    if (federations.size === 0) throw new Error('Records table returned no federations');
    return sortRecordFederations(federations);
  } catch (error) {
    const [downloaded, browsed] = await Promise.all([
      readRecordsCache(),
      readBoundedCacheKeys(OFFLINE_CACHE_KEYS.recordsBrowse),
    ]);
    const cached = sortRecordFederations([...Object.keys(downloaded?.data ?? {}), ...browsed]);
    if (cached.length > 0) return cached;
    throw error;
  }
}
