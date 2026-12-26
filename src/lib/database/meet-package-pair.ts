import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';

import type { MeetName } from '@/data/types/meet';
import { normalizePlatformKey } from '@/lib/athletes';
import { loggedAs } from '@/lib/device-storage';
import { attempting, promised } from '@/lib/effects';
import { storedMeetData, storedMeetResults, type MeetData } from './meet-data-reads';
import { isOfflineCopy } from './meet-package-health';
import { isNotOutrun, losesRows, OUTRUN_RETRIES, PackageOutrun, packagePairReplaced, usablePackage, type MeetPair, type PackageSnapshot } from './meet-package-store';
import { isClearRunning, wasClearedSince, type ClearEpoch } from './offline-clears';
import { meetEntryUpdated } from './offline-store-index';
import { latestRoster } from './queries';
import { moveCalendarEvents, scheduleResource } from './schedule-resource';

const slotKey = (sessionNumber: number, platform: string) => `${sessionNumber}:${normalizePlatformKey(platform)}`;

const slotTime = (date?: string, startTime?: string, weighInTime?: string) => JSON.stringify([date ?? '', startTime ?? '', weighInTime ?? '']);

type Agreement = 'agrees' | 'differs' | 'untimed';

function agreement({ schedule, athletes }: MeetPair): Agreement {
  const timesBySlot = new Map<string, Set<string>>();
  for (const day of schedule) {
    for (const session of day.sessions) {
      for (const { platform, platformStartTime, platformWeighInTime } of session.platforms) {
        const key = slotKey(session.number, platform);
        const times = timesBySlot.get(key) ?? new Set<string>();
        timesBySlot.set(key, times.add(slotTime(day.fullDate, platformStartTime, platformWeighInTime)));
      }
    }
  }
  let found: Agreement = 'agrees';
  for (const { session } of athletes) {
    if (!session) continue;
    const times = timesBySlot.get(slotKey(session.number, session.platform));
    if (!session.date) {
      if (times) found = 'untimed';
    } else if (!times?.has(slotTime(session.date, session.startTime, session.weighInTime))) {
      return 'differs';
    }
  }
  return found;
}

type StoredCopy = { before: PackageSnapshot | null; shown: MeetData };

const pairStored = Effect.fnUntraced(function* (meet: MeetName, { before, shown }: StoredCopy, pair: MeetPair, startedAt: ClearEpoch) {
  const resultCount = before?.resultCount ?? (yield* storedMeetResults(meet)).length;
  if (!(yield* packagePairReplaced(meet, { before, pair, resultCount, startedAt }))) return;
  if (shown.schedule && !scheduleResource.isEqual(shown.schedule, pair.schedule)) moveCalendarEvents(meet, shown.schedule, pair.schedule);
  yield* meetEntryUpdated(meet, (current) => (current ? { athletesSyncedAt: Date.now(), lastSyncTime: Date.now(), athletesTag: undefined } : null));
});

const packagePairRefreshedOnce = Effect.fnUntraced(function* (meet: MeetName, startedAt: ClearEpoch, rosterDue: Effect.Effect<boolean>) {
  if (!(yield* isOfflineCopy(meet))) return null;
  const stored: StoredCopy = { before: yield* usablePackage(meet), shown: yield* storedMeetData(meet) };
  const [schedule, roster] = yield* Effect.all(
    [
      Effect.result(attempting(() => scheduleResource.revalidate(meet))),
      Effect.result(rosterDue.pipe(Effect.flatMap((due) => (due ? latestRoster(meet, null) : Effect.succeed(null))))),
    ],
    { concurrency: 'unbounded' },
  );
  if (Result.isFailure(roster)) return Result.isFailure(schedule) ? yield* Effect.fail(roster.failure) : null;
  if (Result.isFailure(schedule) || roster.success?.status !== 'fresh' || roster.success.withoutTimes) return null;

  const pair: MeetPair = { schedule: schedule.success.data, athletes: roster.success.value };
  if (schedule.success.refusedFresh || losesRows(stored.shown, pair)) return { schedule: stored.shown.schedule ?? [], athletes: stored.shown.athletes, isSaved: true };
  if (agreement(pair) === 'untimed') {
    const readAgain = yield* latestRoster(meet, null);
    if (readAgain.status !== 'fresh' || readAgain.withoutTimes || losesRows(pair, { ...pair, athletes: readAgain.value })) return null;
    pair.athletes = readAgain.value;
  }
  if (agreement(pair) === 'differs') return null;
  if (isClearRunning(meet) || wasClearedSince(meet, startedAt)) return null;
  const isSaved = yield* pairStored(meet, stored, pair, startedAt).pipe(
    Effect.uninterruptible,
    Effect.as(true),
    Effect.catchIf(isNotOutrun, loggedAs(false, 'Could not store the refreshed schedule and roster:', 'warn')),
  );
  return { ...pair, isSaved };
});

export const packagePairRefreshed = (meet: MeetName, startedAt: ClearEpoch, rosterDue: Effect.Effect<boolean> = Effect.succeed(true)) =>
  packagePairRefreshedOnce(meet, startedAt, rosterDue).pipe(
    Effect.retry({ times: OUTRUN_RETRIES, while: (failure) => failure instanceof PackageOutrun }),
    Effect.catchTag('PackageOutrun', loggedAs(null, 'Other copies kept replacing the refreshed schedule and roster:', 'warn')),
  );

export function refreshPackagePair(meet: MeetName, startedAt: ClearEpoch): Promise<MeetPair | null> {
  return promised(packagePairRefreshed(meet, startedAt));
}
