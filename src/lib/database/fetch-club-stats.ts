import { readClubMeets, readClubMeetStats, readStringList, readUnknown } from './cached-shapes';
import { isRecord } from '@/lib/is-record';
import { createMutableResource } from '@/lib/data/mutable-resource';
import { clubMeetsNewestFirst, type ClubMeet } from '@/lib/club-meets';
import { readOldFormat } from '@/lib/old-formats';
import type { AthleteClub, ClubMeetStats } from '@/types/club';
import {
  getOfflineCache,
  OFFLINE_CACHE_KEYS,
  readBoundedCacheEntry,
  readBoundedCacheKeys,
  removeBoundedCacheEntry,
  setOfflineCache,
  writeBoundedCacheEntry,
} from './offline-cache';
import { fetchApiClubMeets, fetchApiClubMeetStats, fetchApiClubNamesTagged } from '@/lib/api/clubs-api';
import { mapTagged, requireNetwork, resourceEntry } from './tagged-read';

export const MAX_CACHED_CLUB_MEET_LISTS = 20;

export const MAX_CACHED_CLUB_MEET_STATS = 50;

type ApiClubMeetStats = {
  total_athletes: number;
  gold_medals: number;
  silver_medals: number;
  bronze_medals: number;
  total_prs: number;
  perfect_6_for_6: number;
  total_weight_lifted: number;
  snatch_make_rate?: number | null;
  cj_make_rate?: number | null;
  combined_make_rate?: number | null;
  snatch_attempts?: number | null;
  cj_attempts?: number | null;
};

function getClubMeetStatsKey(club: string, meet: string): string {
  return `${club}::${meet}`;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function toApiClubMeetStats(value: unknown): ApiClubMeetStats {
  if (!isRecord(value)) {
    throw new Error('[api] /clubs/meet-stats: expected an object');
  }
  const count = (field: string): number => {
    const read = value[field];
    if (!isFiniteNumber(read)) {
      throw new Error(`[api] /clubs/meet-stats: ${field} is not a finite number`);
    }
    return read;
  };
  const optionalCount = (field: string): number | null | undefined => {
    const read = value[field];
    if (read === undefined || read === null) return read;
    return count(field);
  };
  return {
    total_athletes: count('total_athletes'),
    gold_medals: count('gold_medals'),
    silver_medals: count('silver_medals'),
    bronze_medals: count('bronze_medals'),
    total_prs: count('total_prs'),
    perfect_6_for_6: count('perfect_6_for_6'),
    total_weight_lifted: count('total_weight_lifted'),
    snatch_make_rate: optionalCount('snatch_make_rate'),
    cj_make_rate: optionalCount('cj_make_rate'),
    combined_make_rate: optionalCount('combined_make_rate'),
    snatch_attempts: optionalCount('snatch_attempts'),
    cj_attempts: optionalCount('cj_attempts'),
  };
}

function rateOf(rate: number | null | undefined, tookNone: boolean): number | null {
  return tookNone ? null : (rate ?? null);
}

function mapClubMeetStats(row: ApiClubMeetStats): ClubMeetStats {
  const noSnatches = row.snatch_attempts === 0;
  const noCleanAndJerks = row.cj_attempts === 0;
  return {
    totalAthletes: row.total_athletes,
    goldMedals: row.gold_medals,
    silverMedals: row.silver_medals,
    bronzeMedals: row.bronze_medals,
    totalPRs: row.total_prs,
    perfect6for6: row.perfect_6_for_6,
    totalWeightLifted: row.total_weight_lifted,
    snatchMakeRate: rateOf(row.snatch_make_rate, noSnatches),
    cjMakeRate: rateOf(row.cj_make_rate, noCleanAndJerks),
    combinedMakeRate: rateOf(row.combined_make_rate, noSnatches && noCleanAndJerks),
  };
}

export function clubMeetStatsFromApi(value: unknown): ClubMeetStats {
  return mapClubMeetStats(toApiClubMeetStats(value));
}

async function readClubsCache() {
  return resourceEntry(await getOfflineCache(OFFLINE_CACHE_KEYS.clubs, readStringList));
}

async function rebuildClubMeetsFromAthletes(club: string) {
  const legacy = await readBoundedCacheEntry(OFFLINE_CACHE_KEYS.clubAthletes, club, readUnknown);
  if (!legacy || !Array.isArray(legacy.data)) return null;
  const athletes = legacy.data.filter(
    (row: unknown): row is AthleteClub => isRecord(row) && isNonEmptyString(row.meet),
  );
  return {
    data: clubMeetsNewestFirst(athletes.map((athlete) => ({ meet: athlete.meet, date: athlete.meet_date }))),
    lastUpdatedAt: legacy.lastUpdatedAt,
  };
}

async function readClubMeetsCache(club: string) {
  const cached = await readBoundedCacheEntry(OFFLINE_CACHE_KEYS.clubMeets, club, readClubMeets);
  return cached ?? readOldFormat('clubMeetsAsAthletes', () => rebuildClubMeetsFromAthletes(club));
}

async function readClubMeetStatsCache(club: string, meet: string) {
  return readBoundedCacheEntry(
    OFFLINE_CACHE_KEYS.clubMeetStats,
    getClubMeetStatsKey(club, meet),
    readClubMeetStats,
  );
}

async function fetchAllClubsTagged(knownTag: string | null) {
  await requireNetwork();
  return mapTagged(await fetchApiClubNamesTagged(knownTag), (clubs) => clubs);
}

async function fetchClubMeetsFresh(club: string): Promise<ClubMeet[]> {
  await requireNetwork();
  return clubMeetsNewestFirst(await fetchApiClubMeets(club));
}

async function fetchClubMeetStatsFresh(club: string, meet: string): Promise<ClubMeetStats> {
  await requireNetwork();
  return clubMeetStatsFromApi(await fetchApiClubMeetStats(club, meet));
}

async function persistClubs(clubs: string[], tag: string | null) {
  return resourceEntry(await setOfflineCache(OFFLINE_CACHE_KEYS.clubs, clubs, tag));
}

async function dropAthleteListOfEarlierVersion(club: string): Promise<void> {
  try {
    await removeBoundedCacheEntry(OFFLINE_CACHE_KEYS.clubAthletes, club);
  } catch (error) {
    console.warn("Stored a club's meets but could not remove its older athlete list:", error);
  }
}

async function persistClubMeets(club: string, meets: ClubMeet[]) {
  const stored = await writeBoundedCacheEntry(OFFLINE_CACHE_KEYS.clubMeets, club, meets, MAX_CACHED_CLUB_MEET_LISTS);
  if ((await readBoundedCacheKeys(OFFLINE_CACHE_KEYS.clubMeets)).includes(club)) await dropAthleteListOfEarlierVersion(club);
  return stored;
}

function persistClubMeetStats(club: string, meet: string, stats: ClubMeetStats) {
  return writeBoundedCacheEntry(
    OFFLINE_CACHE_KEYS.clubMeetStats,
    getClubMeetStatsKey(club, meet),
    stats,
    MAX_CACHED_CLUB_MEET_STATS,
  );
}

export const clubsResource = createMutableResource<string[], []>({
  getKey: () => OFFLINE_CACHE_KEYS.clubs,
  loadCached: () => readClubsCache(),
  source: {
    kind: 'tagged',
    fetch: (knownTag) => fetchAllClubsTagged(knownTag),
    persist: (data, tag) => persistClubs(data, tag),
  },
});

export const clubMeetsResource = createMutableResource<ClubMeet[], [string]>({
  getKey: (club) => `${OFFLINE_CACHE_KEYS.clubMeets}:${club}`,
  loadCached: (club) => readClubMeetsCache(club),
  source: {
    kind: 'plain',
    fetch: (club) => fetchClubMeetsFresh(club),
    persist: (data, club) => persistClubMeets(club, data),
  },
});

export const clubMeetStatsResource = createMutableResource<ClubMeetStats, [string, string]>({
  getKey: (club, meet) => `${OFFLINE_CACHE_KEYS.clubMeetStats}:${club}:${meet}`,
  loadCached: (club, meet) => readClubMeetStatsCache(club, meet),
  source: {
    kind: 'plain',
    fetch: (club, meet) => fetchClubMeetStatsFresh(club, meet),
    persist: (data, club, meet) => persistClubMeetStats(club, meet, data),
  },
});

