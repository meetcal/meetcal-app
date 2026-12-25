import * as Effect from 'effect/Effect';

import { isRecord } from '@/lib/is-record';
import { MeetName } from '@/data/types/meet';
import { createKeyedWriteChain, createWriteChain, inTurn } from '@/lib/data/write-chain';
import { logged, storedText, storeJson } from '@/lib/device-storage';
import { promised } from '@/lib/effects';
import { decodePersistedTag } from './persisted-tag';

const STORE_KEY = 'meetcal_offline_store';

export interface MeetIndexEntry {
  lastSyncTime: number;
  athletesSyncedAt?: number;
  athletesTag?: string;
}

export interface OfflineStore {
  meets: {
    [meetId: string]: MeetIndexEntry;
  };
}

const storeWrites = createWriteChain();

const meetDataWriteChain = createKeyedWriteChain();

const meetWriteGenerations = new Map<string, number>();

function bumpMeetWriteGeneration(meetId: string): void {
  meetWriteGenerations.set(meetId, (meetWriteGenerations.get(meetId) ?? 0) + 1);
}

export function meetDataWrites<T>(meetId: string, task: () => Promise<T>): Promise<T> {
  bumpMeetWriteGeneration(meetId);
  const run = meetDataWriteChain(meetId, task);
  const settle = () => bumpMeetWriteGeneration(meetId);
  run.then(settle, settle);
  return run;
}

export const inMeetTurn = <A, E>(meetId: string, work: Effect.Effect<A, E>): Effect.Effect<A, E> =>
  inTurn((task) => meetDataWrites(meetId, task), work);

const storeUpdated = Effect.fnUntraced(function* (mutate: (store: OfflineStore) => void) {
  const store = parseStore(yield* storedText(STORE_KEY));
  mutate(store);
  yield* storeJson(STORE_KEY, store);
});

const storeUpdatedInTurn = (mutate: (store: OfflineStore) => void) => inTurn(storeWrites, storeUpdated(mutate));

export function updateStore(mutate: (store: OfflineStore) => void): Promise<void> {
  return promised(storeUpdatedInTurn(mutate));
}

type MeetEntryChange = (current: MeetIndexEntry | undefined) => Partial<MeetIndexEntry> | null;

export const meetEntryUpdated = Effect.fnUntraced(function* (meetId: string, change: MeetEntryChange) {
  let changed = false;
  yield* storeUpdatedInTurn((store) => {
    const current = store.meets[meetId];
    const next = change(current);
    if (!next) return;
    store.meets[meetId] = { lastSyncTime: 0, ...current, ...next };
    changed = true;
  });
  return changed;
});

export function updateMeetEntry(meetId: string, change: MeetEntryChange): Promise<boolean> {
  return promised(meetEntryUpdated(meetId, change));
}

const storeCreated = Effect.gen(function* () {
  if (yield* storedText(STORE_KEY)) return;
  const initialStore: OfflineStore = { meets: {} };
  yield* storeJson(STORE_KEY, initialStore);
});

export function initStore(): Promise<void> {
  return promised(inTurn(storeWrites, storeCreated).pipe(Effect.catch(logged('Error initializing store:'))));
}

export function getMeetWriteGeneration(meetId: string): number {
  return meetWriteGenerations.get(meetId) ?? 0;
}

export async function getMeetAthletesSyncedAt(meetId: string): Promise<number> {
  try {
    return (await getStore()).meets[meetId]?.athletesSyncedAt ?? 0;
  } catch {
    return 0;
  }
}

export async function getMeetAthletesTag(meetId: string): Promise<string | null> {
  try {
    const entry = (await getStore()).meets[meetId];
    if (!entry || !entry.athletesSyncedAt) return null;
    return decodePersistedTag(entry.athletesTag);
  } catch {
    return null;
  }
}

export async function getLastSyncTime(meet: MeetName): Promise<number | null> {
  return (await getStore()).meets[meet]?.lastSyncTime || null;
}

function toMeetIndexEntry(value: unknown): MeetIndexEntry | null {
  if (!isRecord(value)) return null;
  const timeOrZero = (time: unknown) => (typeof time === 'number' && Number.isFinite(time) ? time : 0);
  return {
    lastSyncTime: timeOrZero(value.lastSyncTime),
    athletesSyncedAt: timeOrZero(value.athletesSyncedAt),
    ...(typeof value.athletesTag === 'string' && value.athletesTag.length > 0 ? { athletesTag: value.athletesTag } : {}),
  };
}

function toOfflineStore(value: unknown): OfflineStore | null {
  if (!isRecord(value)) return null;
  const meetsValue = (value as { meets?: unknown }).meets;
  if (!isRecord(meetsValue)) {
    return null;
  }
  const meets: OfflineStore['meets'] = {};
  let dropped = 0;
  for (const [meetId, entry] of Object.entries(meetsValue)) {
    const stored = toMeetIndexEntry(entry);
    if (stored) {
      meets[meetId] = stored;
    } else {
      dropped += 1;
    }
  }
  if (dropped > 0) {
    console.warn(`Dropped ${dropped} malformed offline store meet entries`);
  }
  return { meets };
}

function parseStore(stored: string | null): OfflineStore {
  if (stored) {
    try {
      const parsed: unknown = JSON.parse(stored);
      const validated = toOfflineStore(parsed);
      if (validated) return validated;
    } catch (error) {
      console.warn('Store payload was invalid, reinitializing:', error);
    }
  }
  return { meets: {} };
}

export const offlineStore = storedText(STORE_KEY).pipe(Effect.map(parseStore));

export function getStore(): Promise<OfflineStore> {
  return promised(offlineStore);
}
