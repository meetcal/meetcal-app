import * as Effect from 'effect/Effect';
import * as Scope from 'effect/Scope';

import { isRecord } from '@/lib/is-record';
import type { Meet, MeetName } from '@/data/types/meet';
import { createWriteChain, inTurn } from '@/lib/data/write-chain';
import { allStorageKeys, decoding, logged, loggedAs, removeStored, storedText, storeJson } from '@/lib/device-storage';
import { toMeetCalendarDate } from '@/utils/dateTime';
import { storedSchedule } from './meet-data-reads';
import { type CurrentEndDates, type SavedEndDate, downloadDates, listedEndDates } from './meets-list-cache';
import { LIFTING_RESULTS_KEY_PREFIX, PACKAGE_KEY_PREFIX, meetIdOfStorageKey } from './offline-storage-keys';
import { meetsWithYearBests } from './package-bests-snapshot';
import { storedPackageEtags } from './package-etags';
import { datesSettled, datesStillToSave, latestListedEnd, observeDownloadDates } from './pending-download-dates';

const EXPLICIT_MEET_DOWNLOADS_KEY = 'meetcal_explicit_meet_downloads';

type ExplicitMeetDownloadEntry = SavedEndDate & { markedAt: number };

type ExplicitMeetDownloads = Record<string, ExplicitMeetDownloadEntry>;

export type DownloadDateSource = { currentDates?: CurrentEndDates; previous?: ExplicitMeetDownloadEntry; uncertain?: boolean };

export type CanRemoveDownload = (entry: ExplicitMeetDownloadEntry | undefined) => boolean;

export const sameDownload = (entry: ExplicitMeetDownloadEntry, expected: ExplicitMeetDownloadEntry | undefined) =>
  expected !== undefined && entry.markedAt === expected.markedAt &&
  entry.endDate === expected.endDate && entry.endDateReconciled === expected.endDateReconciled;

const downloadedUntil = (endDate: string | undefined, endDateReconciled = false): ExplicitMeetDownloadEntry => ({
  markedAt: Date.now(),
  ...(endDate ? { endDate } : {}),
  ...(endDateReconciled ? { endDateReconciled: true } : {}),
});

function parseExplicitMeetDownloads(raw: string): ExplicitMeetDownloads {
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed)) throw new Error('The stored downloads are not a list of meets');
  const downloads: ExplicitMeetDownloads = {};
  for (const [meetId, entry] of Object.entries(parsed)) {
    const { markedAt, endDate, endDateReconciled } = isRecord(entry) ? entry : {};
    downloads[meetId] = {
      markedAt: typeof markedAt === 'number' ? markedAt : 0,
      ...(typeof endDate === 'string' ? { endDate } : {}),
      ...(typeof endDateReconciled === 'boolean' ? { endDateReconciled } : {}),
    };
  }
  return downloads;
}

const readableDownloads = storedText(EXPLICIT_MEET_DOWNLOADS_KEY).pipe(
  Effect.flatMap((raw) => decoding(() => (raw === null ? {} : parseExplicitMeetDownloads(raw)))),
);

export const storedDownloads = readableDownloads.pipe(
  Effect.catchTag('StoredUnreadable', (failure) =>
    loggedAs<ExplicitMeetDownloads>({}, 'Stored explicit meet downloads are not valid JSON:')(failure),
  ),
);

const explicitDownloadsWrites = createWriteChain();

export const withDownloadSnapshot = <A, E>(read: Effect.Effect<A, E, Scope.Scope>) =>
  Effect.scope.pipe(
    Effect.flatMap((scope) => inTurn(explicitDownloadsWrites, read.pipe(Scope.provide(scope)))),
    Effect.uninterruptible,
  );

const lastScheduledDay = (meetId: string) =>
  storedSchedule(meetId).pipe(
    Effect.map((schedule) => schedule?.map(({ fullDate }) => toMeetCalendarDate(fullDate)).sort().at(-1)),
    Effect.catch(loggedAs(undefined, "Could not read a rebuilt download's last day:", 'warn')),
  );

type DateFallback = 'schedule' | 'unknown';

const meetsWithStoredPackages = Effect.fnUntraced(function* (fallback: DateFallback) {
  const resultsKeys = (yield* allStorageKeys).filter((key) => key.startsWith(LIFTING_RESULTS_KEY_PREFIX) || key.startsWith(PACKAGE_KEY_PREFIX));
  const meetIds = new Set([...Object.keys(yield* storedPackageEtags), ...(yield* meetsWithYearBests), ...resultsKeys.flatMap((key) => meetIdOfStorageKey(key) ?? [])]);
  const listed = yield* listedEndDates;
  const downloads: ExplicitMeetDownloads = {};
  for (const meetId of meetIds) {
    const endDate = listed?.get(meetId) ?? (fallback === 'schedule' ? yield* lastScheduledDay(meetId) : undefined);
    downloads[meetId] = downloadedUntil(endDate, listed?.has(meetId));
  }
  return { downloads, rebuilt: true };
});

const registryRecovered = (fallback: DateFallback) => readableDownloads.pipe(
  Effect.map((downloads) => ({ downloads, rebuilt: false })),
  Effect.catchTag('StoredUnreadable', (failure) =>
    Effect.andThen(logged('Rebuilding the damaged list of downloads from the stored packages:')(failure), meetsWithStoredPackages(fallback)),
  ),
);

const downloadsRebuiltIfDamaged = registryRecovered('schedule').pipe(Effect.map(({ downloads }) => downloads));
const writableDownloads = registryRecovered('unknown').pipe(Effect.map(({ downloads }) => downloads));

const downloadAdded = Effect.fnUntraced(function* (meetId: MeetName, endDate: string | undefined, source: DownloadDateSource) {
  const downloads = yield* writableDownloads;
  const prior = downloads[meetId];
  const live = source.currentDates?.();
  const confirmed = source.currentDates && prior?.endDateReconciled;
  const updated = confirmed && !sameDownload(prior, source.previous) ? prior.endDate ?? '' : undefined;
  const listed = latestListedEnd(meetId, live);
  const reconciled = listed !== undefined || Boolean(live || confirmed || source.previous?.endDateReconciled);
  const next = downloadedUntil(listed ?? updated ?? endDate, reconciled);
  if (source.uncertain && listed === undefined && updated === undefined) next.endDateReconciled = false;
  downloads[meetId] = next;
  yield* storeJson(EXPLICIT_MEET_DOWNLOADS_KEY, downloads);
  yield* datesSettled(meetId);
});

const downloadRemoved = Effect.fnUntraced(function* (meetId: MeetName, canRemove?: CanRemoveDownload) {
  const downloads = yield* (canRemove ? readableDownloads : writableDownloads);
  if (canRemove && !canRemove(downloads[meetId])) return false;
  if (downloads[meetId]) {
    delete downloads[meetId];
    yield* storeJson(EXPLICIT_MEET_DOWNLOADS_KEY, downloads);
  }
  yield* datesSettled(meetId);
  return true;
});

export const downloadForgotten = (meetId: MeetName, canRemove?: CanRemoveDownload) =>
  inTurn(explicitDownloadsWrites, downloadRemoved(meetId, canRemove)).pipe(
    Effect.catchTag('StoredUnreadable', loggedAs(!canRemove, 'Left the damaged list of downloads as it is:')),
  );

export const downloadRecorded = (meetId: MeetName, endDate?: string, source: DownloadDateSource = {}) =>
  inTurn(explicitDownloadsWrites, downloadAdded(meetId, endDate, source));

export const allDownloadsForgotten = inTurn(explicitDownloadsWrites, removeStored(EXPLICIT_MEET_DOWNLOADS_KEY).pipe(Effect.andThen(datesSettled())));

const endDatesUpdated = Effect.fnUntraced(function* (
  downloads: ExplicitMeetDownloads,
  endDates: ReadonlyMap<string, string> | null,
  snapshot: ExplicitMeetDownloads,
  rebuilt = false,
) {
  if (!endDates) return snapshot;
  const expected = { ...snapshot };
  let changed = rebuilt;
  for (const [meetId, endDate] of endDates) {
    const entry = downloads[meetId];
    if (!entry || !sameDownload(entry, snapshot[meetId]) || (entry.endDate === endDate && entry.endDateReconciled)) continue;
    downloads[meetId] = { ...entry, endDate, endDateReconciled: true };
    expected[meetId] = downloads[meetId];
    changed = true;
  }
  if (changed) yield* storeJson(EXPLICIT_MEET_DOWNLOADS_KEY, downloads);
  return expected;
});

export const downloadEndDatesUpdated = (current: CurrentEndDates, snapshot: ExplicitMeetDownloads) =>
  inTurn(explicitDownloadsWrites, storedDownloads.pipe(Effect.flatMap((downloads) => endDatesUpdated(downloads, current(), snapshot))));

export const explicitlyDownloaded = (meetId: MeetName) =>
  downloadsRebuiltIfDamaged.pipe(
    Effect.map((downloads) => Boolean(downloads[meetId])),
    Effect.catch(loggedAs(false, 'Could not read whether the meet was downloaded:', 'warn')),
  );

const meetIdsOf = (downloads: ExplicitMeetDownloads) => new Set(Object.keys(downloads));

export const downloadedMeetIds = storedDownloads.pipe(Effect.map(meetIdsOf));

export const recoveredMeetIds = downloadsRebuiltIfDamaged.pipe(Effect.map(meetIdsOf));

export const readableDownloadedMeetIds = readableDownloads.pipe(Effect.map(meetIdsOf));

export const downloadEntries = (downloads: ExplicitMeetDownloads, rebuilt = false) =>
  Object.entries(downloads).map(([meet, entry]) => ({
    meet: meet as MeetName,
    ...entry,
    fromSchedule: rebuilt && !entry.endDateReconciled,
  }));

export const recordedDownloads = registryRecovered('schedule').pipe(Effect.map(({ downloads, rebuilt }) => downloadEntries(downloads, rebuilt)));

const datesRemembered = Effect.fnUntraced(function* (meets: Meet[]) {
  observeDownloadDates(meets);
  const { downloads, rebuilt } = yield* registryRecovered('unknown');
  const entries = downloadEntries(downloads);
  if (entries.length > 0) {
    const dates = yield* downloadDates(entries, () => meets);
    const ends = new Map(entries.map(({ meet, endDate, endDateReconciled }) => [
      meet, dates.endOf(meet, endDate) ?? (endDateReconciled && endDate ? endDate : ''),
    ]));
    yield* endDatesUpdated(downloads, ends, downloads, rebuilt);
  }
});

export const withDownloadDates = <E>(meets: Meet[], save: Effect.Effect<void, E>) =>
  inTurn(explicitDownloadsWrites, datesRemembered(meets).pipe(
    Effect.tapError(() => datesStillToSave(meets)),
    Effect.andThen(datesSettled()),
    Effect.andThen(save),
  ));
