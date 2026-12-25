import { isRecord } from '@/lib/is-record';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { MeetName } from '@/data/types/meet';
import { createKeyedWriteChain, createWriteChain } from '@/lib/data/write-chain';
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

export async function updateStore(mutate: (store: OfflineStore) => void): Promise<void> {
  await storeWrites(async () => {
    const store = await getStore();
    mutate(store);
    await AsyncStorage.setItem(STORE_KEY, JSON.stringify(store));
  });
}

export async function updateMeetEntry(
  meetId: string,
  change: (current: MeetIndexEntry | undefined) => Partial<MeetIndexEntry> | null,
): Promise<boolean> {
  let changed = false;
  await updateStore((store) => {
    const current = store.meets[meetId];
    const next = change(current);
    if (!next) return;
    store.meets[meetId] = { lastSyncTime: 0, ...current, ...next };
    changed = true;
  });
  return changed;
}

export async function initStore(): Promise<void> {
  try {
    await storeWrites(async () => {
      const store = await AsyncStorage.getItem(STORE_KEY);
      if (!store) {
        const initialStore: OfflineStore = {
          meets: {}
        };
        await AsyncStorage.setItem(STORE_KEY, JSON.stringify(initialStore));
      }
    });
  } catch (error) {
    console.error('Error initializing store:', error);
  }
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
  try {
    const data = await getStore();
    return data.meets[meet]?.lastSyncTime || null;
  } catch (error) {
    console.error('Error getting last sync time:', error);
    return null;
  }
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

export async function getStore(): Promise<OfflineStore> {
  const store = await AsyncStorage.getItem(STORE_KEY);
  if (store) {
    try {
      const parsed: unknown = JSON.parse(store);
      const validated = toOfflineStore(parsed);
      if (validated) {
        return validated;
      }
    } catch (error) {
      console.warn('Store payload was invalid, reinitializing:', error);
    }
  }

  return { meets: {} };
}
