import * as Effect from 'effect/Effect';

import type { AthleteBests } from '@/data/types/athletes';
import { serverEntitlementRefreshed, subscriberPass } from '@/lib/api/entitlement-api';
import { apiTokenRevoked, siriTokenIssued } from '@/lib/api/siri-tokens-api';
import { clubMeets, clubMeetStats, clubNamesTagged } from '@/lib/api/clubs-api';
import { freshMeetPackage, meetPackageUnlessUnchanged } from '@/lib/api/meet-package-api';
import {
  adaptiveRecords,
  allRecords,
  intlRankingsTagged,
  nationalRankingsTagged,
  qualifyingTotalCategories,
  qualifyingTotalsTagged,
  recordCategories,
  recordsTagged,
  standardsTagged,
  wsoAgeGroups,
  wsoListTagged,
  wsoRecordsTagged,
} from '@/lib/api/reference-api';
import { revalidated, type TaggedAnswer } from '@/lib/api/revalidated-reads';
import { athleteLookup, athleteSearch, recentResults, resultsByNames, yearBestsOf } from '@/lib/api/results-api';
import { savedSessionDeleted, savedSessionPut, savedSessionRows, savedSessionsDeleted } from '@/lib/api/saved-sessions-api';
import { autoUnsaveChanged, userPreferences } from '@/lib/api/user-preferences-api';
import { wrappedAnswer } from '@/lib/api/wrapped-api';
import { meetByName, meetSchedule, meetsList, plainRoster, sessionRoster, taggedRoster } from '@/lib/api/meets-api';
import { athleteBestsSaved, storedAthleteBests } from '@/lib/database/athlete-bests-store';
import { allAthleteHistoryCleared, orphanedHistoryPruned } from '@/lib/database/athlete-history-clears';
import { athleteHistoryDownloaded, athleteHistoryPlanned, type HistoryPass } from '@/lib/database/athlete-history-download';
import { athleteHistoriesSaved, cachedAthleteResults, cachedResults, namesWithoutHistory } from '@/lib/database/athlete-history-store';
import { browsedResults, browsedResultsSaved } from '@/lib/database/browsed-athlete-results';
import { expiredDownloadsCleared } from '@/lib/database/downloaded-meet-expiry';
import { historyDownloadPlanned, historySynced, historySyncedAt, pendingHistory, pendingHistorySaved, pendingNamesSaved } from '@/lib/database/history-download-state';
import { cachedMeetsListCleared, meetAccessTouched, oldMeetDataCleanedUp } from '@/lib/database/meet-cache-eviction';
import { everyMeetCleared, implicitMeetDataCleared, meetDataCleared } from '@/lib/database/meet-data-clears';
import { downloadedMeetIds, downloadForgotten, downloadRecorded, explicitlyDownloaded, recordedDownloads } from '@/lib/database/meet-downloads-registry';
import { storedMeetData, storedMeetResults, storedScheduleOrEmpty } from '@/lib/database/meet-data-reads';
import { meetAthletesSaved, meetLiftingResultsSaved, scheduleVerified, storedRosterCurrent } from '@/lib/database/meet-data-saves';
import { cachedMeetNamed, cachedMeets, meetsListSaved } from '@/lib/database/meets-list-cache';
import { meetAthletesSyncedAt, meetAthletesTag, meetEntryUpdated } from '@/lib/database/offline-store-index';
import { packageSnapshotSaved } from '@/lib/database/meet-package-store';
import {
  boundedCacheEntry,
  boundedCacheEntryRemoved,
  boundedCacheEntryWritten,
  boundedCacheKeys,
  browseCachesCleared,
  offlineCacheSyncedAt,
  offlineCopy,
  offlineCopySaved,
  type OfflineCacheEntry,
} from '@/lib/database/offline-cache';
import type { ReadCached } from '@/lib/database/cached-shapes';
import { storedYearBests, yearBestsSaved } from '@/lib/database/package-bests-snapshot';
import { packageEtagCleared, packageEtagSaved, storedPackageEtag } from '@/lib/database/package-etags';
import { latestRoster, latestSessionRoster } from '@/lib/database/queries';
import { sessionRosterSaved, storedSessionRoster } from '@/lib/database/session-roster-cache';
import { networkRequired } from '@/lib/database/tagged-read';
import { promised } from '@/lib/effects';
import { sessionsCommitted, storedSessions, storedSessionsRemoved } from '@/lib/saved-sessions-store';
import { sessionEditsRecorded, sessionEditTimes, sessionsResetRecorded } from '@/lib/session-edit-times';
import { promising } from '@/test-support/promising';

export const fetchAccessPass = promising(subscriberPass);
export const refreshServerEntitlement = promising(serverEntitlementRefreshed);
export const issueSiriToken = promising(siriTokenIssued);
export const revokeApiToken = promising(apiTokenRevoked);

export const saveAthleteHistoryBatch = promising(athleteHistoriesSaved);
export const findAthleteNamesWithoutHistory = promising(namesWithoutHistory);
export const getAllCachedLiftingResultsForAthlete = promising(cachedAthleteResults);
export const getAllCachedLiftingResultsForAthletes = promising(cachedResults);
export const saveAthleteBestsBatch = promising((bests: Record<string, AthleteBests>, fetchedAt?: number) =>
  athleteBestsSaved(Object.entries(bests).map(([name, saved]) => ({ owner: { name }, bests: saved })), 'lookup', fetchedAt));
export const getStoredAthleteBestsForNames = promising((names: readonly string[], now?: number) => storedAthleteBests(names.map((name) => ({ name })), now));
export const readBrowsedAthleteResults = promising(browsedResults);
export const saveBrowsedAthleteResults = promising(browsedResultsSaved);
export const getMeetData = promising(storedMeetData);
export const saveMeetAthletes = promising(meetAthletesSaved);
export const markMeetAthletesCurrent = promising(storedRosterCurrent);
export const getMeetAthletesTag = promising(meetAthletesTag);
export const fetchRosterTagged = promising(latestRoster);
export const saveMeetLiftingResults = promising(meetLiftingResultsSaved);
export const getMeetLiftingResults = promising(storedMeetResults);
export const getMeetSchedule = promising(storedScheduleOrEmpty);
export const clearAllAthleteHistory = promising(() => allAthleteHistoryCleared);
export const clearAllMeetData = promising(() => everyMeetCleared);
export const clearMeetData = promising((meet: string) => meetDataCleared(meet).pipe(Effect.asVoid));
export const clearBrowseCaches = promising(() => browseCachesCleared);
export const getExplicitlyDownloadedMeetIds = promising(() => downloadedMeetIds);
export const clearImplicitMeetData = promising(implicitMeetDataCleared);
export const pruneOrphanedAthleteHistory = promising(orphanedHistoryPruned);

export const touchMeetAccess = promising(meetAccessTouched);
export const clearCachedMeetsList = promising(() => cachedMeetsListCleared);
export const markMeetExplicitlyDownloaded = (meet: string, downloaded: boolean, options?: { endDate?: string }) =>
  promised(downloaded ? downloadRecorded(meet, options?.endDate) : downloadForgotten(meet).pipe(Effect.asVoid));
export const isMeetExplicitlyDownloaded = promising(explicitlyDownloaded);
export const clearExpiredDownloadedMeets = promising(expiredDownloadsCleared);
export const getExplicitMeetDownloadEntries = promising(() => recordedDownloads.pipe(
  Effect.map((downloads) => downloads.map(({ meet, endDate }) => ({ meet, endDate }))),
));
export const cleanupOldMeetData = promising(() => oldMeetDataCleanedUp);
export const updateMeetEntry = promising(meetEntryUpdated);
export const getMeetAthletesSyncedAt = promising(meetAthletesSyncedAt);

export const savePackageSnapshot = promising(packageSnapshotSaved);
export const savePackageEtag = promising(packageEtagSaved);
export const getStoredPackageEtag = promising(storedPackageEtag);
export const clearPackageEtag = promising(packageEtagCleared);
export const readPackageBestsSnapshot = promising(storedYearBests);
export const writePackageBestsSnapshot = promising(yearBestsSaved);

export const markHistorySynced = promising(historySynced);
export const readHistorySyncedAt = promising(() => historySyncedAt);
export const readPendingHistory = promising(() => pendingHistory);
export const writePendingHistory = promising(pendingHistorySaved);
export const addPendingHistoryNames = promising(pendingNamesSaved);
export const planAthleteHistory = promising(athleteHistoryPlanned);
export const runAthleteHistory = (meet: string, pass: HistoryPass) => promised(athleteHistoryDownloaded(meet, pass, Effect.void));

type HistoryPlanInput = Omit<Parameters<typeof historyDownloadPlanned<never>>[0], 'missingNames'>;

export const planHistoryDownload = ({ findMissing, ...input }: HistoryPlanInput & { findMissing: () => Promise<string[]> }) =>
  promised(historyDownloadPlanned({ ...input, missingNames: Effect.promise(findMissing) }));

export const fetchApiMeetByName = promising(meetByName);
export const fetchApiMeets = promising(() => meetsList);
export const fetchApiSchedule = promising(meetSchedule);
export const getCachedMeets = promising(() => cachedMeets);
export const setCachedMeets = promising(meetsListSaved);
export const getCachedMeetByName = promising(cachedMeetNamed);
export const markMeetScheduleVerified = promising(scheduleVerified);

export const fetchApiRosterTagged = promising(taggedRoster);
export const fetchAthlete = promising(athleteLookup);
export const fetchApiResultsByNames = promising(resultsByNames);
export const fetchApiRecentResultsByNames = promising(recentResults);
export const fetchApiYearBestsByNames = promising((names: readonly string[], ...asked: Parameters<typeof yearBestsOf> extends [unknown, ...infer Rest] ? Rest : never) =>
  yearBestsOf(names.map((name) => ({ name })), ...asked));
export const fetchApiAthletes = promising(plainRoster);
export const fetchApiAthletesWithSession = promising(sessionRoster);
export const searchApi = promising(athleteSearch);
export const fetchWrapped = promising(wrappedAnswer);

const freshAnswer = (meet: string, historyCutoffDate: string) =>
  freshMeetPackage(meet, historyCutoffDate).pipe(Effect.map((fresh) => ({ status: 'fresh' as const, ...fresh })));

export const fetchApiMeetPackageConditional = (meet: string, historyCutoffDate = '2024-01-01', ifNoneMatch?: string | null) =>
  promised(ifNoneMatch ? meetPackageUnlessUnchanged(meet, historyCutoffDate, ifNoneMatch) : freshAnswer(meet, historyCutoffDate));

export const fetchApiRecords = promising(() => allRecords);
export const fetchApiRecordsTagged = promising(recordsTagged);
export const fetchApiRecordCategories = promising(() => recordCategories);
export const fetchApiQualifyingTotalCategories = promising(() => qualifyingTotalCategories);
export const fetchApiQualifyingTotalsTagged = promising(qualifyingTotalsTagged);
export const fetchApiStandardsTagged = promising(standardsTagged);
export const fetchApiIntlRankingsTagged = promising(intlRankingsTagged);
export const fetchApiNationalRankingsTagged = promising(nationalRankingsTagged);
export const fetchApiWsoRecordsTagged = promising(wsoRecordsTagged);
export const fetchApiWsoListTagged = promising(wsoListTagged);
export const fetchApiWsoAgeGroups = promising(wsoAgeGroups);
export const fetchApiAdaptiveRecords = promising(adaptiveRecords);
export const fetchApiClubNamesTagged = promising(clubNamesTagged);
export const fetchApiClubMeets = promising(clubMeets);
export const fetchApiClubMeetStats = promising(clubMeetStats);
export const revalidateTagged = <T>(...asked: Parameters<typeof revalidated<T>>): Promise<TaggedAnswer<T>> => promised(revalidated(...asked));

export const getOfflineCacheSyncedAt = promising(offlineCacheSyncedAt);
export const getOfflineCache = <T>(key: string, read: ReadCached<T>): Promise<OfflineCacheEntry<T> | null> => promised(offlineCopy(key, read));
export const setOfflineCache = <T>(key: string, data: T, tag?: string | null) => promised(offlineCopySaved(key, data, tag));
export const readBoundedCacheEntry = <T>(cacheKey: string, entryKey: string, read: ReadCached<T>) =>
  promised(boundedCacheEntry(cacheKey, entryKey, read));
export const readBoundedCacheKeys = promising(boundedCacheKeys);
export const writeBoundedCacheEntry = <T>(...asked: Parameters<typeof boundedCacheEntryWritten<T>>) => promised(boundedCacheEntryWritten(...asked));
export const removeBoundedCacheEntry = promising(boundedCacheEntryRemoved);
export const requireNetwork = promising(() => networkRequired);

export const fetchAthletesWithSession = promising(latestSessionRoster);
export const getSessionAthletesFromMeetCache = promising(storedSessionRoster);
export const saveSessionAthletes = promising(sessionRosterSaved);

export const readStoredSessions = promising(storedSessions);
export const commitStoredSessions = promising(sessionsCommitted);
export const removeStoredSessions = promising(storedSessionsRemoved);
export const readSessionEditTimes = promising(sessionEditTimes);
export const recordSessionEdits = promising(sessionEditsRecorded);
export const recordSessionsReset = promising(sessionsResetRecorded);
export const fetchSavedSessions = promising(savedSessionRows);
export const putSavedSession = promising(savedSessionPut);
export const deleteSavedSession = promising(savedSessionDeleted);
export const deleteSavedSessions = promising(savedSessionsDeleted);
export const fetchUserPreferences = promising(userPreferences);
export const patchAutoUnsavePreference = promising(autoUnsaveChanged);
