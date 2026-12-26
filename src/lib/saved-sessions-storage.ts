import AsyncStorage from '@react-native-async-storage/async-storage';
import { createKeyedWriteChain } from '@/lib/data/write-chain';
import { isAccountDeleted } from '@/lib/deleted-accounts';
import { parseEditTimes, parseOutbox, parseStoredSessions } from '@/lib/saved-sessions-codec';
import { isRecord } from '@/lib/is-record';
import { getSavedSessionsKey } from '@/utils/session';

export const RESET_ALL_MEETS = '*';
export const getSavedSessionsOutboxKey = (userId: string) => `@saved_sessions_outbox_${userId}`;
export const getSessionEditTimesKey = (userId: string) => `@saved_session_edit_times_${userId}`;
export const getSessionCommitKey = (userId: string) => `@saved_session_commit_${userId}`;

export type SessionCommit = { list: string; outbox: string; edits?: string };

const enqueue = createKeyedWriteChain();
const ready = new Set<string>();

function keysOf(userId: string, commit: SessionCommit): Record<string, string> {
  return {
    [getSavedSessionsKey(userId)]: commit.list,
    [getSavedSessionsOutboxKey(userId)]: commit.outbox,
    ...(commit.edits === undefined ? {} : { [getSessionEditTimesKey(userId)]: commit.edits }),
  };
}

async function project(userId: string, commit: SessionCommit): Promise<void> {
  const entries = keysOf(userId, commit);
  await AsyncStorage.setMany(entries);
  const saved = await AsyncStorage.getMany(Object.keys(entries));
  if (isAccountDeleted(userId)) {
    await AsyncStorage.removeMany(Object.keys(entries));
  } else if (Object.entries(entries).some(([key, value]) => saved[key] !== value)) {
    throw new Error('Saved sessions: incomplete storage write');
  }
  const key = getSessionCommitKey(userId);
  await AsyncStorage.removeItem(key);
  if (await AsyncStorage.getItem(key) !== null) throw new Error('Saved sessions: cleanup incomplete');
  ready.add(userId);
}

async function recover(userId: string): Promise<void> {
  if (ready.has(userId) || isAccountDeleted(userId)) return;
  const raw = await AsyncStorage.getItem(getSessionCommitKey(userId));
  if (raw === null) {
    ready.add(userId);
    return;
  }
  const value: unknown = JSON.parse(raw);
  if (!isRecord(value) || typeof value.list !== 'string' || typeof value.outbox !== 'string' ||
    (value.edits !== undefined && typeof value.edits !== 'string')) {
    throw new Error('Saved sessions: unreadable pending commit');
  }
  parseStoredSessions(value.list, true);
  parseOutbox(value.outbox, true);
  if (value.edits !== undefined) parseEditTimes(value.edits, true);
  if (!isAccountDeleted(userId)) await project(userId, { list: value.list, outbox: value.outbox, edits: value.edits });
}

export function withSessionStorage<T>(userId: string, task: () => Promise<T>): Promise<T> {
  return enqueue(userId, async () => {
    await recover(userId);
    return task();
  });
}

export async function persistSessionCommit(userId: string, commit: SessionCommit): Promise<void> {
  if (isAccountDeleted(userId)) throw new Error('Saved sessions: account deleted');
  const key = getSessionCommitKey(userId);
  ready.delete(userId);
  await AsyncStorage.setItem(key, JSON.stringify(commit));
  if (isAccountDeleted(userId)) {
    await AsyncStorage.removeItem(key);
    throw new Error('Saved sessions: account deleted');
  }
  try {
    await project(userId, commit);
  } catch (error) {
    console.warn('Saved sessions: committed changes will be applied on the next read', error);
  }
}
