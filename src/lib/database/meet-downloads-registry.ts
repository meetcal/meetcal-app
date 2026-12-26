import * as Effect from 'effect/Effect';

import { isRecord } from '@/lib/is-record';
import { MeetName } from '@/data/types/meet';
import { createWriteChain, inTurn } from '@/lib/data/write-chain';
import { decoding, logged, loggedAs, removeStored, storedText, storeJson } from '@/lib/device-storage';
import { promised } from '@/lib/effects';
import { storedPackageEtags } from './package-etags';

const EXPLICIT_MEET_DOWNLOADS_KEY = 'meetcal_explicit_meet_downloads';

type ExplicitMeetDownloadEntry = {
  markedAt: number;
  endDate?: string;
};

type ExplicitMeetDownloads = Record<string, ExplicitMeetDownloadEntry>;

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

const meetsWithStoredPackages = storedPackageEtags.pipe(
  Effect.map((etags): ExplicitMeetDownloads => {
    const downloads: ExplicitMeetDownloads = {};
    for (const meetId of Object.keys(etags)) downloads[meetId] = { markedAt: Date.now() };
    return downloads;
  }),
);

const downloadAdded = Effect.fnUntraced(function* (meetId: MeetName, endDate: string | undefined) {
  const downloads = yield* readableDownloads.pipe(
    Effect.catchTag('StoredUnreadable', (failure) =>
      Effect.andThen(logged('Rebuilding the damaged list of downloads from the stored packages:')(failure), meetsWithStoredPackages),
    ),
  );
  downloads[meetId] = { markedAt: Date.now(), ...(endDate ? { endDate } : {}) };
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

export function markMeetExplicitlyDownloaded(meetId: MeetName, downloaded: boolean, options?: { endDate?: string }): Promise<void> {
  return promised(downloaded ? inTurn(explicitDownloadsWrites, downloadAdded(meetId, options?.endDate)) : downloadForgotten(meetId));
}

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
  storedDownloads.pipe(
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

export async function getExplicitMeetDownloadEntries(): Promise<{ meet: MeetName; endDate?: string }[]> {
  const downloads = await promised(storedDownloads);
  return Object.entries(downloads).map(([meet, entry]) => ({
    meet: meet as MeetName,
    ...(entry.endDate ? { endDate: entry.endDate } : {}),
  }));
}
