import * as Effect from 'effect/Effect';

import { isRecord } from '@/lib/is-record';
import { MeetName } from '@/data/types/meet';
import { createWriteChain, inTurn } from '@/lib/data/write-chain';
import { allStorageKeys, decoding, logged, loggedAs, removeStored, storedText, storeJson } from '@/lib/device-storage';
import { promised } from '@/lib/effects';
import { toMeetCalendarDate } from '@/utils/dateTime';
import { storedSchedule } from './meet-data-reads';
import { listedEndDates } from './meets-list-cache';
import { LIFTING_RESULTS_KEY_PREFIX, PACKAGE_KEY_PREFIX, meetIdOfStorageKey } from './offline-storage-keys';
import { meetsWithYearBests } from './package-bests-snapshot';
import { storedPackageEtags } from './package-etags';

const EXPLICIT_MEET_DOWNLOADS_KEY = 'meetcal_explicit_meet_downloads';

type ExplicitMeetDownloadEntry = {
  markedAt: number;
  endDate?: string;
};

type ExplicitMeetDownloads = Record<string, ExplicitMeetDownloadEntry>;

const downloadedUntil = (endDate: string | undefined): ExplicitMeetDownloadEntry => ({
  markedAt: Date.now(),
  ...(endDate ? { endDate } : {}),
});

function parseExplicitMeetDownloads(raw: string): ExplicitMeetDownloads {
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed)) throw new Error('The stored downloads are not a list of meets');
  const downloads: ExplicitMeetDownloads = {};
  for (const [meetId, entry] of Object.entries(parsed)) {
    const { markedAt, endDate } = isRecord(entry) ? entry : {};
    downloads[meetId] = {
      markedAt: typeof markedAt === 'number' ? markedAt : Date.now(),
      ...(typeof endDate === 'string' ? { endDate } : {}),
    };
  }
  return downloads;
}

const readableDownloads = storedText(EXPLICIT_MEET_DOWNLOADS_KEY).pipe(
  Effect.flatMap((raw) => decoding(() => (raw ? parseExplicitMeetDownloads(raw) : {}))),
);

export const storedDownloads = readableDownloads.pipe(
  Effect.catchTag('StoredUnreadable', (failure) =>
    loggedAs<ExplicitMeetDownloads>({}, 'Stored explicit meet downloads are not valid JSON:')(failure),
  ),
);

const explicitDownloadsWrites = createWriteChain();

const lastScheduledDay = (meetId: string) =>
  storedSchedule(meetId).pipe(
    Effect.map((schedule) => schedule?.map(({ fullDate }) => toMeetCalendarDate(fullDate)).sort().at(-1)),
    Effect.catch(loggedAs(undefined, "Could not read a rebuilt download's last day:", 'warn')),
  );

const meetsWithStoredPackages = Effect.gen(function* () {
  const resultsKeys = (yield* allStorageKeys).filter((key) => key.startsWith(LIFTING_RESULTS_KEY_PREFIX) || key.startsWith(PACKAGE_KEY_PREFIX));
  const meetIds = new Set([...Object.keys(yield* storedPackageEtags), ...(yield* meetsWithYearBests), ...resultsKeys.flatMap((key) => meetIdOfStorageKey(key) ?? [])]);
  const listed = yield* listedEndDates;
  const downloads: ExplicitMeetDownloads = {};
  for (const meetId of meetIds) downloads[meetId] = downloadedUntil(listed.get(meetId) ?? (yield* lastScheduledDay(meetId)));
  return downloads;
});

const downloadsRebuiltIfDamaged = readableDownloads.pipe(
  Effect.catchTag('StoredUnreadable', (failure) =>
    Effect.andThen(logged('Rebuilding the damaged list of downloads from the stored packages:')(failure), meetsWithStoredPackages),
  ),
);

const downloadAdded = Effect.fnUntraced(function* (meetId: MeetName, endDate: string | undefined) {
  const downloads = yield* downloadsRebuiltIfDamaged;
  downloads[meetId] = downloadedUntil(endDate);
  yield* storeJson(EXPLICIT_MEET_DOWNLOADS_KEY, downloads);
});

const downloadRemoved = Effect.fnUntraced(function* (meetId: MeetName) {
  const downloads = yield* readableDownloads;
  delete downloads[meetId];
  yield* storeJson(EXPLICIT_MEET_DOWNLOADS_KEY, downloads);
});

export const downloadForgotten = (meetId: MeetName) =>
  inTurn(explicitDownloadsWrites, downloadRemoved(meetId)).pipe(
    Effect.catchTag('StoredUnreadable', logged('Left the damaged list of downloads as it is:')),
  );

export const downloadRecorded = (meetId: MeetName, endDate?: string) =>
  inTurn(explicitDownloadsWrites, downloadAdded(meetId, endDate));

export const allDownloadsForgotten = inTurn(explicitDownloadsWrites, removeStored(EXPLICIT_MEET_DOWNLOADS_KEY));

const endDatesUpdated = Effect.fnUntraced(function* (endDates: ReadonlyMap<string, string>) {
  const downloads = yield* storedDownloads;
  let changed = false;
  for (const [meetId, endDate] of endDates) {
    const entry = downloads[meetId];
    if (!entry || entry.endDate === endDate) continue;
    downloads[meetId] = { ...entry, endDate };
    changed = true;
  }
  if (changed) yield* storeJson(EXPLICIT_MEET_DOWNLOADS_KEY, downloads);
});

export const downloadEndDatesUpdated = (endDates: ReadonlyMap<string, string>) =>
  inTurn(explicitDownloadsWrites, endDatesUpdated(endDates));

export const explicitlyDownloaded = (meetId: MeetName) =>
  downloadsRebuiltIfDamaged.pipe(
    Effect.map((downloads) => Boolean(downloads[meetId])),
    Effect.catch(loggedAs(false, 'Could not read whether the meet was downloaded:', 'warn')),
  );

export function isMeetExplicitlyDownloaded(meetId: MeetName): Promise<boolean> {
  return promised(explicitlyDownloaded(meetId));
}

const meetIdsOf = (downloads: ExplicitMeetDownloads) => new Set(Object.keys(downloads));

export const downloadedMeetIds = storedDownloads.pipe(Effect.map(meetIdsOf));

export const readableDownloadedMeetIds = readableDownloads.pipe(Effect.map(meetIdsOf));

export function getExplicitlyDownloadedMeetIds(): Promise<Set<string>> {
  return promised(downloadedMeetIds);
}

export const recordedDownloads = downloadsRebuiltIfDamaged.pipe(
  Effect.map((downloads) => Object.entries(downloads).map(([meet, { endDate }]) => ({ meet: meet as MeetName, endDate }))),
);
