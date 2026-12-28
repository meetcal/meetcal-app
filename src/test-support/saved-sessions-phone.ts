import { ConvexError } from 'convex/values';
import * as Effect from 'effect/Effect';

import { fakeServer } from '../../convex-tests/support/server';
import { deleteSavedSession, deleteSavedSessions, putSavedSession, savedSessions } from '../../convex/users';
import type { LiftResult } from '@/data/types/athletes';
import { setApiTransportForTests } from '@/test-support/promised-transport';
import { attempting } from '@/lib/effects';
import { getSavedSessionsOutboxKey, outboxFlushed, storedOutbox } from '@/lib/saved-sessions-outbox';
import type { LoadSavedSessionsDeps } from '@/lib/saved-sessions-load';
import { createWriteChain, type WriteChain } from '@/lib/data/write-chain';
import { createSavedSessionsCache, type SavedSession, sessionsCommitted, storedSessions } from '@/lib/saved-sessions-store';
import { loadSavedSessions, saveAllFromAthletes } from '@/test-support/promised-saved-sessions';
import { apiFailure } from '@/test-support/recording-transport';
import { getSavedSessionsKey } from '@/utils/session';

export const userId = 'test-athlete';
export const meet = 'Example Open';
export const listKey = getSavedSessionsKey(userId);
export const outboxKey = getSavedSessionsOutboxKey(userId);

export const tokenFor = (owner: string) => `header.${Buffer.from(JSON.stringify({ sub: owner })).toString('base64url')}.sig`;
export const token = tokenFor(userId);

const LIST = 'users:savedSessions';

const handlers: Record<string, unknown> = {
  [LIST]: savedSessions,
  'users:putSavedSession': putSavedSession,
  'users:deleteSavedSession': deleteSavedSession,
  'users:deleteSavedSessions': deleteSavedSessions,
};

interface ServerEvents {
  beforeList?: () => void | Promise<void>;
  afterList?: () => void | Promise<void>;
  beforeWrite?: () => void | Promise<void>;
  afterWrite?: () => void | Promise<void>;
}

export function installServer(events: ServerEvents = {}) {
  const call = fakeServer().as(userId);
  setApiTransportForTests(async (request) => {
    if (request.kind === 'clock') return Date.now();
    if (request.token !== token) throw new Error('Wrong account');
    const isList = request.fn === LIST;
    await (isList ? events.beforeList : events.beforeWrite)?.();
    const answer = await call(handlers[request.fn], request.args).catch((error: unknown) => {
      throw error instanceof ConvexError ? apiFailure(error.data.status, error.data) : error;
    });
    await (isList ? events.afterList : events.afterWrite)?.();
    return answer;
  });
  return call;
}

export const sessionNumbered = (number: number, changes: Partial<SavedSession> = {}): SavedSession => ({
  id: `Example-Open-${number}-Red`, meet, sessionNumber: number, platform: 'Red',
  weightClass: '69', startTime: '9:00 AM', weighInTime: '7:00 AM', date: '2099-06-20', ...changes,
});

const athletesInSessions = (count: number, start = 1) => Array.from({ length: count }, (_, i): LiftResult => ({
  name: `Person ${start + i}`, memberId: String(start + i), age: 21, club: 'Club', adaptive: false,
  weightClass: '69', entryTotal: 100, gender: 'Women',
  session: { number: start + i, platform: 'Red', date: '2099-06-20', startTime: '9:00 AM' },
}));

export function device(changes: Partial<Pick<LoadSavedSessionsDeps, 'getToken' | 'pruneStartedSessions' | 'verified'>> = {}, onTurn = () => {}) {
  let visible: SavedSession[] = [];
  let isSignedIn = true;
  let isInQueue = false;
  const outsideQueue: string[] = [];
  const afterSignOut: string[] = [];
  const shows = <Shown extends unknown[]>(name: string, show: (...shown: Shown) => void) =>
    jest.fn((...shown: Shown) => {
      if (isSignedIn) show(...shown);
      else afterSignOut.push(name);
    });
  const onlyInQueue = <A, E>(name: string, work: Effect.Effect<A, E>) =>
    Effect.suspend(() => {
      if (!isInQueue) outsideQueue.push(name);
      return work;
    });
  const publish = shows('list', (next: SavedSession[]) => { visible = next; });
  const store = {
    cache: createSavedSessionsCache(),
    isActive: (owner: string) => isSignedIn && owner === userId,
    publish,
  };
  const inOrder = createWriteChain();
  const turnStarted = Effect.sync(() => {
    isInQueue = true;
    onTurn();
  });
  const turnEnded = Effect.sync(() => {
    isInQueue = false;
  });
  const queue: WriteChain = (work) => inOrder(turnStarted.pipe(Effect.andThen(work), Effect.ensuring(turnEnded)));
  const getToken = changes.getToken ?? (async () => token);
  const pruned = shows('prune', () => {});
  const deps = {
    store, userId, getToken, verified: true, queue,
    readStoredSessions: (force = false) => onlyInQueue('read', storedSessions(store, userId, force)),
    commitSessions: (next: SavedSession[]) => onlyInQueue('commit', sessionsCommitted(store, userId, next)),
    isActive: store.isActive,
    publishPending: shows('pending list', (next: SavedSession[]) => { visible = next; }),
    reloadWithoutPruning: jest.fn(),
    syncOutbox: () => outboxFlushed(userId, async () => (isSignedIn ? getToken() : null)),
    refreshPendingCount: jest.fn((_syncExpected?: boolean) => storedOutbox(userId).pipe(Effect.ignore)),
    pruneStartedSessions: attempting(async () => pruned()),
    unconfirmedEdits: new Map(),
    setAuthExpired: shows('auth expired', (_expired: boolean) => {}),
    setIsLoading: shows('loading', (_loading: boolean) => {}),
    setSyncFailed: shows('sync failed', (_failed: boolean) => {}),
    ...changes,
  };
  return {
    ...deps,
    pruned, outsideQueue, afterSignOut,
    signOut: () => { isSignedIn = false; },
    list: () => visible,
    load: () => loadSavedSessions(deps),
    bulk: (count: number, start = 1) => saveAllFromAthletes(deps, athletesInSessions(count, start), meet),
  };
}
