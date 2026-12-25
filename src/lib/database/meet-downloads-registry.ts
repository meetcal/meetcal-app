import * as Effect from 'effect/Effect';

import { isRecord } from '@/lib/is-record';
import { MeetName } from '@/data/types/meet';
import { createWriteChain, inTurn } from '@/lib/data/write-chain';
import { logged, removeStored, storedText, storeJson } from '@/lib/device-storage';
import { promised } from '@/lib/effects';

const EXPLICIT_MEET_DOWNLOADS_KEY = 'meetcal_explicit_meet_downloads';

type ExplicitMeetDownloadEntry = {
  markedAt: number;
  endDate?: string;
};

type ExplicitMeetDownloads = Record<string, ExplicitMeetDownloadEntry>;

function parseExplicitMeetDownloads(raw: string): ExplicitMeetDownloads {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isRecord(parsed)) {
      const entries = Object.entries(parsed);
      return entries.reduce<ExplicitMeetDownloads>((acc, [meetId, value]) => {
        if (!value || typeof value !== 'object') return acc;
        const entry = value as { markedAt?: unknown; endDate?: unknown };
        acc[meetId] = {
          markedAt:
            typeof entry.markedAt === 'number' ? entry.markedAt : Date.now(),
          ...(typeof entry.endDate === 'string' ? { endDate: entry.endDate } : {}),
        };
        return acc;
      }, {});
    }

    return {};
  } catch (error) {
    console.error('Stored explicit meet downloads are not valid JSON:', error);
    return {};
  }
}

const storedDownloads = storedText(EXPLICIT_MEET_DOWNLOADS_KEY).pipe(Effect.map((raw) => (raw ? parseExplicitMeetDownloads(raw) : {})));

export function getExplicitMeetDownloads(): Promise<ExplicitMeetDownloads> {
  return promised(storedDownloads);
}

const explicitDownloadsWrites = createWriteChain();

const downloadMarked = Effect.fnUntraced(function* (meetId: MeetName, downloaded: boolean, endDate: string | undefined) {
  const downloads = yield* storedDownloads;
  if (downloaded) {
    downloads[meetId] = { markedAt: Date.now(), ...(endDate ? { endDate } : {}) };
  } else {
    delete downloads[meetId];
  }
  yield* storeJson(EXPLICIT_MEET_DOWNLOADS_KEY, downloads);
});

export function markMeetExplicitlyDownloaded(meetId: MeetName, downloaded: boolean, options?: { endDate?: string }): Promise<void> {
  return promised(inTurn(explicitDownloadsWrites, downloadMarked(meetId, downloaded, options?.endDate)));
}

export function forgetAllMeetDownloads(): Promise<void> {
  return promised(inTurn(explicitDownloadsWrites, removeStored(EXPLICIT_MEET_DOWNLOADS_KEY)));
}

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

export function updateDownloadEndDates(endDates: ReadonlyMap<string, string>): Promise<void> {
  return promised(inTurn(explicitDownloadsWrites, endDatesUpdated(endDates)));
}

export function isMeetExplicitlyDownloaded(meetId: MeetName): Promise<boolean> {
  return promised(
    storedDownloads.pipe(
      Effect.map((downloads) => Boolean(downloads[meetId])),
      Effect.catch((failure) => logged('Could not read whether the meet was downloaded:', 'warn')(failure).pipe(Effect.as(false))),
    ),
  );
}

export async function getExplicitlyDownloadedMeetIds(): Promise<Set<string>> {
  return new Set(Object.keys(await getExplicitMeetDownloads()));
}

export async function getExplicitMeetDownloadEntries(): Promise<{ meet: MeetName; endDate?: string }[]> {
  const downloads = await getExplicitMeetDownloads();
  return Object.entries(downloads).map(([meet, entry]) => ({
    meet: meet as MeetName,
    ...(entry.endDate ? { endDate: entry.endDate } : {}),
  }));
}
