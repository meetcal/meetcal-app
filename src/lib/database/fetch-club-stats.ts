import * as Effect from 'effect/Effect';

import { logged } from '@/lib/device-storage';
import { bugsAsFailures } from '@/lib/effects';
import { readClubMeets, readClubMeetStats, readStringList, readUnknown } from './cached-shapes';
import { isRecord } from '@/lib/is-record';
import { createMutableResource } from '@/lib/data/mutable-resource';
import { clubMeetsNewestFirst, type ClubMeet } from '@/lib/club-meets';
import { readOldFormat } from '@/lib/old-formats';
import type { AthleteClub, ClubMeetStats } from '@/types/club';
import {
  boundedCacheEntry,
  boundedCacheEntryRemoved,
  boundedCacheEntryWritten,
  boundedCacheKeys,
  OFFLINE_CACHE_KEYS,
  offlineCopy,
  offlineCopySaved,
} from './offline-cache';
import { clubMeets, clubMeetStats, clubNamesTagged } from '@/lib/api/clubs-api';
import { networkRequired, resourceEntry, taggedReadOnline } from './tagged-read';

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

const clubMeetsFromAthletes = Effect.fnUntraced(function* (club: string) {
  const legacy = yield* boundedCacheEntry(OFFLINE_CACHE_KEYS.clubAthletes, club, readUnknown);
  if (!legacy || !Array.isArray(legacy.data)) return null;
  const athletes = legacy.data.filter(
    (row: unknown): row is AthleteClub => isRecord(row) && isNonEmptyString(row.meet),
  );
  return {
    data: clubMeetsNewestFirst(athletes.map((athlete) => ({ meet: athlete.meet, date: athlete.meet_date }))),
    lastUpdatedAt: legacy.lastUpdatedAt,
  };
});

const offlineClubMeets = Effect.fnUntraced(function* (club: string) {
  const cached = yield* boundedCacheEntry(OFFLINE_CACHE_KEYS.clubMeets, club, readClubMeets);
  return cached ?? (yield* readOldFormat('clubMeetsAsAthletes', () => clubMeetsFromAthletes(club)));
});

const olderAthleteListDropped = (club: string) =>
  boundedCacheEntryRemoved(OFFLINE_CACHE_KEYS.clubAthletes, club).pipe(
    bugsAsFailures,
    Effect.catch(logged("Stored a club's meets but could not remove its older athlete list:", 'warn')),
  );

const clubMeetsSaved = Effect.fnUntraced(function* (club: string, meets: ClubMeet[]) {
  const stored = yield* boundedCacheEntryWritten(OFFLINE_CACHE_KEYS.clubMeets, club, meets, MAX_CACHED_CLUB_MEET_LISTS);
  if ((yield* boundedCacheKeys(OFFLINE_CACHE_KEYS.clubMeets)).includes(club)) yield* olderAthleteListDropped(club);
  return stored;
});

export const clubsResource = createMutableResource<string[], []>({
  getKey: () => OFFLINE_CACHE_KEYS.clubs,
  loadCached: () => offlineCopy(OFFLINE_CACHE_KEYS.clubs, readStringList).pipe(Effect.map(resourceEntry)),
  source: {
    kind: 'tagged',
    fetch: (knownTag) => taggedReadOnline(clubNamesTagged(knownTag), (clubs) => clubs),
    persist: (data, tag) => offlineCopySaved(OFFLINE_CACHE_KEYS.clubs, data, tag).pipe(Effect.map(resourceEntry)),
  },
});

export const clubMeetsResource = createMutableResource<ClubMeet[], [string]>({
  getKey: (club) => `${OFFLINE_CACHE_KEYS.clubMeets}:${club}`,
  loadCached: offlineClubMeets,
  source: {
    kind: 'plain',
    fetch: (club) => networkRequired.pipe(Effect.andThen(clubMeets(club)), Effect.map(clubMeetsNewestFirst)),
    persist: (data, club) => clubMeetsSaved(club, data),
  },
});

export const clubMeetStatsResource = createMutableResource<ClubMeetStats, [string, string]>({
  getKey: (club, meet) => `${OFFLINE_CACHE_KEYS.clubMeetStats}:${club}:${meet}`,
  loadCached: (club, meet) => boundedCacheEntry(OFFLINE_CACHE_KEYS.clubMeetStats, getClubMeetStatsKey(club, meet), readClubMeetStats),
  source: {
    kind: 'plain',
    fetch: (club, meet) => networkRequired.pipe(Effect.andThen(clubMeetStats(club, meet)), Effect.map(clubMeetStatsFromApi)),
    persist: (data, club, meet) =>
      boundedCacheEntryWritten(OFFLINE_CACHE_KEYS.clubMeetStats, getClubMeetStatsKey(club, meet), data, MAX_CACHED_CLUB_MEET_STATS),
  },
});

