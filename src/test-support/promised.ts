import * as Effect from 'effect/Effect';

import { freshMeetPackage, meetPackageUnlessUnchanged } from '@/lib/api/meet-package-api';
import { athleteLookup, athleteSearch, recentResults, resultsByNames, yearBestsByNames } from '@/lib/api/results-api';
import { wrappedAnswer } from '@/lib/api/wrapped-api';
import { plainRoster, sessionRoster, taggedRoster } from '@/lib/api/meets-api';
import { athleteBestsSaved, storedAthleteBests } from '@/lib/database/athlete-bests-store';
import { orphanedHistoryPruned } from '@/lib/database/athlete-history-clears';
import { athleteHistoryDownloaded, athleteHistoryPlanned, type HistoryPass } from '@/lib/database/athlete-history-download';
import { athleteHistoriesSaved, cachedAthleteResults, cachedResults, namesWithoutHistory } from '@/lib/database/athlete-history-store';
import { browsedResults, browsedResultsSaved } from '@/lib/database/browsed-athlete-results';
import { historyDownloadPlanned, historySynced, historySyncedAt, pendingHistory, pendingHistorySaved, pendingNamesSaved } from '@/lib/database/history-download-state';
import { cachedMeetsListCleared, meetAccessTouched, oldMeetDataCleanedUp } from '@/lib/database/meet-cache-eviction';
import { implicitMeetDataCleared } from '@/lib/database/meet-data-clears';
import { downloadForgotten, downloadRecorded, recordedDownloads } from '@/lib/database/meet-downloads-registry';
import { storedMeetData, storedMeetResults } from '@/lib/database/meet-data-reads';
import { meetAthletesSaved, meetLiftingResultsSaved, storedRosterCurrent } from '@/lib/database/meet-data-saves';
import { meetAthletesSyncedAt, meetAthletesTag, meetEntryUpdated } from '@/lib/database/offline-store-index';
import { packageSnapshotSaved } from '@/lib/database/meet-package-store';
import { storedYearBests, yearBestsSaved } from '@/lib/database/package-bests-snapshot';
import { packageEtagCleared, packageEtagSaved, storedPackageEtag } from '@/lib/database/package-etags';
import { latestRoster } from '@/lib/database/queries';
import { promised } from '@/lib/effects';

const promising =
  <Asked extends readonly unknown[], A, E>(work: (...asked: Asked) => Effect.Effect<A, E>) =>
  (...asked: Asked): Promise<A> =>
    promised(work(...asked));

export const saveAthleteHistoryBatch = promising(athleteHistoriesSaved);
export const findAthleteNamesWithoutHistory = promising(namesWithoutHistory);
export const getAllCachedLiftingResultsForAthlete = promising(cachedAthleteResults);
export const getAllCachedLiftingResultsForAthletes = promising(cachedResults);
export const saveAthleteBestsBatch = promising(athleteBestsSaved);
export const getStoredAthleteBestsForNames = promising(storedAthleteBests);
export const readBrowsedAthleteResults = promising(browsedResults);
export const saveBrowsedAthleteResults = promising(browsedResultsSaved);
export const getMeetData = promising(storedMeetData);
export const saveMeetAthletes = promising(meetAthletesSaved);
export const markMeetAthletesCurrent = promising(storedRosterCurrent);
export const getMeetAthletesTag = promising(meetAthletesTag);
export const fetchRosterTagged = promising(latestRoster);
export const saveMeetLiftingResults = promising(meetLiftingResultsSaved);
export const getMeetLiftingResults = promising(storedMeetResults);
export const clearImplicitMeetData = promising(implicitMeetDataCleared);
export const pruneOrphanedAthleteHistory = promising(orphanedHistoryPruned);

export const touchMeetAccess = promising(meetAccessTouched);
export const clearCachedMeetsList = promising(() => cachedMeetsListCleared);
export const markMeetExplicitlyDownloaded = (meet: string, downloaded: boolean, options?: { endDate?: string }) =>
  promised(downloaded ? downloadRecorded(meet, options?.endDate) : downloadForgotten(meet));
export const getExplicitMeetDownloadEntries = promising(() => recordedDownloads);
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

export const fetchApiRosterTagged = promising(taggedRoster);
export const fetchAthlete = promising(athleteLookup);
export const fetchApiResultsByNames = promising(resultsByNames);
export const fetchApiRecentResultsByNames = promising(recentResults);
export const fetchApiYearBestsByNames = promising(yearBestsByNames);
export const fetchApiAthletes = promising(plainRoster);
export const fetchApiAthletesWithSession = promising(sessionRoster);
export const searchApi = promising(athleteSearch);
export const fetchWrapped = promising(wrappedAnswer);

const freshAnswer = (meet: string, historyCutoffDate: string) =>
  freshMeetPackage(meet, historyCutoffDate).pipe(Effect.map((fresh) => ({ status: 'fresh' as const, ...fresh })));

export const fetchApiMeetPackageConditional = (meet: string, historyCutoffDate = '2024-01-01', ifNoneMatch?: string | null) =>
  promised(ifNoneMatch ? meetPackageUnlessUnchanged(meet, historyCutoffDate, ifNoneMatch) : freshAnswer(meet, historyCutoffDate));
