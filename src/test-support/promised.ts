import * as Effect from 'effect/Effect';

import { freshMeetPackage, meetPackageUnlessUnchanged } from '@/lib/api/meet-package-api';
import { resultsByNames } from '@/lib/api/results-api';
import { orphanedHistoryPruned } from '@/lib/database/athlete-history-clears';
import { athleteHistoryDownloaded, athleteHistoryPlanned, type HistoryPass } from '@/lib/database/athlete-history-download';
import { athleteHistoriesSaved, namesWithoutHistory } from '@/lib/database/athlete-history-store';
import { historyDownloadPlanned, historySynced, historySyncedAt, pendingHistory, pendingHistorySaved, pendingNamesSaved } from '@/lib/database/history-download-state';
import { implicitMeetDataCleared } from '@/lib/database/meet-data-clears';
import { storedMeetResults } from '@/lib/database/meet-data-reads';
import { meetLiftingResultsSaved } from '@/lib/database/meet-data-saves';
import { storedYearBests, yearBestsSaved } from '@/lib/database/package-bests-snapshot';
import { packageEtagCleared, packageEtagSaved, storedPackageEtag } from '@/lib/database/package-etags';
import { promised } from '@/lib/effects';

const promising =
  <Asked extends readonly unknown[], A, E>(work: (...asked: Asked) => Effect.Effect<A, E>) =>
  (...asked: Asked): Promise<A> =>
    promised(work(...asked));

export const saveAthleteHistoryBatch = promising(athleteHistoriesSaved);
export const findAthleteNamesWithoutHistory = promising(namesWithoutHistory);
export const saveMeetLiftingResults = promising(meetLiftingResultsSaved);
export const getMeetLiftingResults = promising(storedMeetResults);
export const clearImplicitMeetData = promising(implicitMeetDataCleared);
export const pruneOrphanedAthleteHistory = promising(orphanedHistoryPruned);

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

export const fetchApiResultsByNames = promising(resultsByNames);

const freshAnswer = (meet: string, historyCutoffDate: string) =>
  freshMeetPackage(meet, historyCutoffDate).pipe(Effect.map((fresh) => ({ status: 'fresh' as const, ...fresh })));

export const fetchApiMeetPackageConditional = (meet: string, historyCutoffDate = '2024-01-01', ifNoneMatch?: string | null) =>
  promised(ifNoneMatch ? meetPackageUnlessUnchanged(meet, historyCutoffDate, ifNoneMatch) : freshAnswer(meet, historyCutoffDate));
