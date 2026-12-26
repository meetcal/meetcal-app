import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';

import type { LiftResult } from '@/data/types/athletes';
import { normalizeLiftResults } from '@/lib/athletes';
import { jsonEqual } from '@/lib/data/mutable-resource';
import { allStorageKeys, decoding, logged, loggedAs, storedText, storeJson } from '@/lib/device-storage';
import { isRecord } from '@/lib/is-record';
import { isSchedule } from '@/lib/schedule-shape';
import type { Schedule } from '@/types/schedule';
import { wasClearedSince, type ClearEpoch } from './offline-clears';
import { athletesStorageKey, packageStorageKey, scheduleStorageKey, sessionAthletesKeyPrefix } from './offline-storage-keys';
import { inMeetTurn, meetEntryUpdated, offlineStore } from './offline-store-index';
import { removeAllStored } from './storage-batches';

export type MeetPair = { schedule: Schedule; athletes: LiftResult[] };

export type PackageSnapshot = MeetPair & {
  etag: string | null;
  resultCount: number;
  bestNames: string[];
};

function platformCount(schedule: Schedule): number {
  let count = 0;
  for (const day of schedule) {
    for (const session of day.sessions) count += session.platforms.length;
  }
  return count;
}

function readSnapshot(raw: string): PackageSnapshot {
  const row: unknown = JSON.parse(raw);
  if (!isRecord(row) || !isSchedule(row.schedule) || !Array.isArray(row.athletes) ||
      (row.etag !== null && typeof row.etag !== 'string') || typeof row.resultCount !== 'number' ||
      !Number.isSafeInteger(row.resultCount) || row.resultCount < 0 ||
      !Array.isArray(row.bestNames) || !row.bestNames.every((name) => typeof name === 'string') ||
      row.schedule.length !== row.dayCount || platformCount(row.schedule) !== row.platformCount) {
    throw new Error('Invalid offline meet package');
  }
  const athletes = normalizeLiftResults(row.athletes);
  if (athletes.length !== row.athletes.length || athletes.length !== row.athleteCount) {
    throw new Error('Incomplete offline roster');
  }
  return { schedule: row.schedule, athletes, etag: row.etag, resultCount: row.resultCount, bestNames: row.bestNames };
}

export const storedPackage = (meet: string) =>
  storedText(packageStorageKey(meet)).pipe(Effect.flatMap((raw) => decoding(() => raw === null ? null : readSnapshot(raw))));

export const usablePackage = (meet: string) =>
  storedPackage(meet).pipe(Effect.catchTag('StoredUnreadable', loggedAs<PackageSnapshot | null>(null, 'Ignoring a damaged meet package:', 'warn')));

export const isMeetPackaged = (meet: string) => usablePackage(meet).pipe(Effect.map((pkg) => pkg !== null));

export const losesRows = (stored: { schedule: Schedule | null; athletes: LiftResult[] }, next: MeetPair) =>
  (Boolean(stored.schedule?.length) && !next.schedule.length) || (stored.athletes.length > 0 && !next.athletes.length);

const revisions = new Map<string, number>();

export const packageRevision = (meet: string) => revisions.get(meet) ?? 0;

export const separateCopiesRemoved = Effect.fnUntraced(
  function* (meet: string) {
    const keys = yield* allStorageKeys;
    const sessions = yield* decoding(() => sessionAthletesKeyPrefix(meet));
    yield* removeAllStored(keys.filter((key) => key === scheduleStorageKey(meet) || key === athletesStorageKey(meet) || key.startsWith(sessions)));
  },
  (work) => work.pipe(Effect.catch(logged('Could not remove the copies a meet package replaces:', 'warn'))),
);

const snapshotWritten = Effect.fnUntraced(function* (meet: string, snapshot: PackageSnapshot) {
  const key = packageStorageKey(meet);
  const record = { ...snapshot, athleteCount: snapshot.athletes.length, dayCount: snapshot.schedule.length, platformCount: platformCount(snapshot.schedule) };
  yield* decoding(() => readSnapshot(JSON.stringify(record)));
  revisions.set(meet, packageRevision(meet) + 1);
  yield* storeJson(key, record);
  const saved = yield* storedText(key);
  yield* decoding(() => {
    if (saved !== JSON.stringify(record)) throw new Error('Offline meet package did not persist');
  });
  yield* separateCopiesRemoved(meet);
});

export class PackageOutrun extends Data.TaggedError('PackageOutrun')<{ message: string }> {}

export const isNotOutrun = <E>(failure: E): failure is Exclude<E, PackageOutrun> => !(failure instanceof PackageOutrun);

export const OUTRUN_RETRIES = 2;

const snapshotWrittenUnlessOutrun = Effect.fnUntraced(function* (meet: string, snapshot: PackageSnapshot, revision: number) {
  if (packageRevision(meet) !== revision) {
    return yield* new PackageOutrun({ message: `A newer copy of ${meet} was saved while its package was on the way` });
  }
  const before = yield* usablePackage(meet);
  const packageSyncedAt = (yield* offlineStore).meets[meet]?.packageSyncedAt;
  yield* meetEntryUpdated(meet, () => ({ packageSyncedAt: 0, athletesTag: undefined }));
  yield* snapshotWritten(meet, snapshot).pipe(
    Effect.tapError(() =>
      usablePackage(meet).pipe(
        Effect.flatMap((kept) => (jsonEqual(kept, before) ? meetEntryUpdated(meet, () => ({ packageSyncedAt })) : Effect.void)),
        Effect.catch(logged('Could not keep the sync time of the package that is still stored:', 'warn')),
      ),
    ),
  );
});

export const packageSnapshotSaved = (meet: string, snapshot: PackageSnapshot, revision: number) =>
  inMeetTurn(meet, snapshotWrittenUnlessOutrun(meet, snapshot, revision));

type PairWrite = { before: PackageSnapshot | null; pair: MeetPair; resultCount: number; startedAt: ClearEpoch };

const pairReplaced = Effect.fnUntraced(function* (meet: string, { before, pair: { schedule, athletes }, resultCount, startedAt }: PairWrite) {
  if (wasClearedSince(meet, startedAt)) return false;
  const current = yield* usablePackage(meet);
  if (!jsonEqual(current, before)) {
    if (current && jsonEqual([current.schedule, current.athletes], [schedule, athletes])) return false;
    return yield* new PackageOutrun({ message: `Another copy of ${meet} was saved while its schedule and roster were on the way` });
  }
  if (!before) yield* meetEntryUpdated(meet, (entry) => (entry?.packageSyncedAt ? { packageSyncedAt: 0 } : null));
  if (!before || !jsonEqual([before.schedule, before.athletes], [schedule, athletes])) {
    yield* snapshotWritten(meet, { resultCount, bestNames: before?.bestNames ?? [], schedule, athletes, etag: null });
  } else {
    yield* separateCopiesRemoved(meet);
  }
  return true;
});

export const packagePairReplaced = (meet: string, write: PairWrite) => inMeetTurn(meet, pairReplaced(meet, write));
