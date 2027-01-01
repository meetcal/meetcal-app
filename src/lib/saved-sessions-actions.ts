import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';

import { LiftResult } from '@/data/types/athletes';
import { MeetName } from '@/data/types/meet';
import { inTurn, type WriteChain } from '@/lib/data/write-chain';
import { latestSchedule } from '@/lib/database/latest-schedule';
import { logged, loggedAs } from '@/lib/device-storage';
import { bugsAsFailures } from '@/lib/effects';
import { posthog } from '@/lib/posthog';
import {
  mergeSessionBatch,
  revertRefusedSave,
  sessionsFromAthletes,
  upsertSession,
} from '@/lib/saved-sessions-list';
import {
  countPendingWrites,
  currentDeliverySeq,
  deliveriesSince,
  type FlushResult,
  localEditFinished,
  mergeServerSessions,
  mustRefetchSince,
  RESET_ALL_MEETS,
  resetQueued,
  sessionBatchQueued,
  sessionDeleteQueued,
  sessionPutQueued,
  storedOutbox,
  uncommittedRemovalsDiscarded,
} from '@/lib/saved-sessions-outbox';
import {
  hasEditSince,
  sessionEditsRecorded,
  sessionEditTimes,
  sessionsResetRecorded,
} from '@/lib/session-edit-times';
import type { LocalEdit, SavedSession } from '@/lib/saved-sessions-store';
import type { Schedule as ScheduleType } from '@/types/schedule';

type QueueFailure = Effect.Error<ReturnType<typeof sessionPutQueued>>;

export interface SavedSessionsActionDeps {
  userId: string | null;
  queue: WriteChain;
  isActive: (userId: string) => boolean;
  publishPending: (sessions: SavedSession[]) => void;
  readStoredSessions: (force?: boolean) => Effect.Effect<SavedSession[], Error>;
  commitSessions: (nextSessions: SavedSession[]) => Effect.Effect<void, Error>;
  syncOutbox: () => Effect.Effect<FlushResult | null, Error>;
  reloadWithoutPruning: () => void;
  unconfirmedEdits: Map<string, Effect.Effect<unknown, QueueFailure>>;
}

class AccountChanged extends Data.TaggedError('AccountChanged')<{ message: string }> {}

class LocalSyncPending extends Data.TaggedError('LocalSyncPending')<{ message: string }> {}

const accountChanged = () => new AccountChanged({ message: 'Saved sessions: account changed' });

const editRecorded = (userId: string, edit: LocalEdit) =>
  'ids' in edit ? sessionEditsRecorded(userId, edit.ids, edit.at) : sessionsResetRecorded(userId, edit.reset, edit.at);

const editProjected = (
  deps: SavedSessionsActionDeps,
  userId: string,
  sessions: SavedSession[],
  edit: LocalEdit,
  nextRev: number,
  isRetry = false,
) =>
  Effect.gen(function* () {
    if (!deps.isActive(userId)) return false;
    yield* deps.commitSessions(sessions);
    if (!deps.isActive(userId)) return false;
    const recorded = editRecorded(userId, edit);
    if (isRetry) {
      yield* recorded.pipe(
        bugsAsFailures,
        Effect.catch(logged('Saved sessions: could not record when an edit happened; sending it anyway')),
      );
    } else {
      yield* recorded;
    }
    yield* localEditFinished(userId, nextRev);
    return true;
  }).pipe(
    bugsAsFailures,
    Effect.tapError(logged('Saved sessions: queued edit still needs local sync')),
    Effect.catch(() =>
      Effect.sync(() => {
        if (deps.isActive(userId)) deps.publishPending(sessions);
        return false;
      }),
    ),
  );

const editStaged = Effect.fnUntraced(function* <T extends number | number[]>(
  deps: SavedSessionsActionDeps,
  userId: string,
  sessions: SavedSession[],
  edit: LocalEdit,
  queued: Effect.Effect<T, QueueFailure>,
  isSentAgain = false,
) {
  if (!deps.isActive(userId)) return yield* accountChanged();
  const revisions = yield* queued.pipe(
    Effect.catchTag('SessionWriteUnconfirmed', () =>
      Effect.sync(() => {
        if (!isSentAgain) deps.unconfirmedEdits.set(userId, queued);
        if (deps.isActive(userId)) deps.publishPending(sessions);
        return null;
      }),
    ),
  );
  if (revisions === null) return null;
  const last = typeof revisions === 'number' ? revisions : revisions[revisions.length - 1]!;
  yield* editProjected(deps, userId, sessions, edit, last + 1);
  return revisions;
});

const unconfirmedEditQueued = Effect.fnUntraced(function* (deps: SavedSessionsActionDeps, userId: string) {
  const queued = deps.unconfirmedEdits.get(userId);
  if (!queued || !deps.isActive(userId)) return;
  if (!(yield* storedOutbox(userId)).local) yield* queued;
  deps.unconfirmedEdits.delete(userId);
});

export const sessionsRecovered = Effect.fnUntraced(function* (deps: SavedSessionsActionDeps, userId: string, force = false) {
  yield* unconfirmedEditQueued(deps, userId);
  const [stored, outbox] = yield* Effect.all([deps.readStoredSessions(force), storedOutbox(userId)], { concurrency: 2 });
  if (!deps.isActive(userId)) return yield* accountChanged();
  if (!outbox.local) {
    if (!outbox.marksLocalEdits) yield* uncommittedRemovalsDiscarded(userId, outbox, stored);
    const queued = outbox.marksLocalEdits ? outbox : yield* storedOutbox(userId);
    return countPendingWrites(queued) > 0 ? mergeServerSessions(stored, queued) : stored;
  }
  const sessions = mergeServerSessions(stored, outbox);
  if (!(yield* editProjected(deps, userId, sessions, outbox.local, outbox.nextRev, true))) {
    return yield* new LocalSyncPending({ message: 'Saved sessions: local sync pending' });
  }
  return sessions;
});

const MAX_EDIT_WAITS = 5;

const editWaited = (deps: SavedSessionsActionDeps) => inTurn(deps.queue, Effect.void);

const queuedSynced = Effect.fnUntraced(function* (deps: SavedSessionsActionDeps) {
  const rejected = new Set<number>();
  const start = currentDeliverySeq();
  const isRefusalUnsettled = yield* Effect.gen(function* () {
    for (let attempt = 0; attempt < MAX_EDIT_WAITS; attempt += 1) {
      const flush = yield* deps.syncOutbox();
      for (const rev of flush?.rejected ?? []) rejected.add(rev);
      if (!flush?.waitingForEdit) break;
      yield* editWaited(deps);
    }
    return deps.userId !== null && (yield* storedOutbox(deps.userId)).refusedRev !== undefined;
  }).pipe(bugsAsFailures, Effect.catch(loggedAs(false, 'Saved sessions: sync failed after queueing')));
  const isListOutdated = deps.userId !== null && mustRefetchSince(deps.userId, start);
  if (rejected.size > 0 || isRefusalUnsettled || isListOutdated) deps.reloadWithoutPruning();
  return rejected;
});

export interface SessionEditOptions {
  editedAtMs?: number;
}

export interface SaveSessionOptions extends SessionEditOptions {
  silent?: boolean;
}

interface RecordedSave {
  updatedSession: SavedSession;
  previousSession: SavedSession | undefined;
  rev: number;
}

function captureSessionSaved(session: SavedSession, isUpdate: boolean): void {
  try {
    posthog.capture('session_saved', {
      meet: session.meet,
      session_number: session.sessionNumber,
      platform: session.platform,
      weight_class: session.weightClass,
      is_update: isUpdate,
      athlete_count: session.athleteNames?.length ?? 0,
    });
  } catch (error) {
    console.warn('Could not record session_saved', error);
  }
}

const wasEditedLater = Effect.fnUntraced(function* (
  userId: string,
  sessionId: string,
  meet: MeetName,
  options: SessionEditOptions | undefined,
) {
  if (options?.editedAtMs === undefined) return false;
  return hasEditSince(yield* sessionEditTimes(userId), sessionId, meet, options.editedAtMs);
});

const refusedSavesReverted = Effect.fnUntraced(function* (
  deps: SavedSessionsActionDeps,
  userId: string,
  refused: readonly RecordedSave[],
) {
  const outbox = yield* storedOutbox(userId);
  if (!deps.isActive(userId)) return;
  let sessions = yield* deps.readStoredSessions();
  let changed = false;
  for (const save of refused) {
    if ((outbox.sessions[save.updatedSession.id]?.rev ?? 0) > save.rev) continue;
    const next = revertRefusedSave(sessions, save.updatedSession, save.previousSession);
    if (next) {
      sessions = next;
      changed = true;
    }
  }
  if (changed) yield* deps.commitSessions(sessions);
});

const savesSynced = Effect.fnUntraced(function* (deps: SavedSessionsActionDeps, userId: string, saves: readonly RecordedSave[]) {
  const rejected = yield* queuedSynced(deps);
  const refused = saves.filter((save) => rejected.has(save.rev));
  if (refused.length === 0) return refused;
  for (const save of refused) {
    console.error(`Saved sessions: server refused ${save.updatedSession.id}`);
  }
  yield* inTurn(deps.queue, refusedSavesReverted(deps, userId, refused));
  return refused;
});

const saveStaged = Effect.fnUntraced(function* (
  deps: SavedSessionsActionDeps,
  userId: string,
  session: SavedSession,
  options: SessionEditOptions | undefined,
) {
  const current = yield* sessionsRecovered(deps, userId);
  if (yield* wasEditedLater(userId, session.id, session.meet, options)) return null;
  const { nextSessions, ...save } = upsertSession(current, session);
  const edit = { ids: [session.id], at: options?.editedAtMs ?? Date.now() };
  const queued = sessionPutQueued(userId, save.updatedSession, edit);
  const rev = yield* editStaged(deps, userId, nextSessions, edit, queued, options?.editedAtMs !== undefined);
  return { ...save, rev };
});

export const sessionSaved = Effect.fnUntraced(
  function* (deps: SavedSessionsActionDeps, session: SavedSession, options?: SaveSessionOptions) {
    const { userId } = deps;
    if (!session.meet) {
      if (userId) console.error('Cannot save session without meet information');
      return false;
    }
    if (!userId) return false;

    const staged = yield* inTurn(deps.queue, saveStaged(deps, userId, session, options));
    if (!staged) return false;
    const { isUpdate, rev, ...save } = staged;

    if (!options?.silent) captureSessionSaved(save.updatedSession, isUpdate);

    if (rev === null) return options?.editedAtMs === undefined;
    return (yield* savesSynced(deps, userId, [{ ...save, rev }])).length === 0;
  },
  bugsAsFailures,
  Effect.catch(loggedAs(false, 'Error saving session:')),
);

const refusedRemovalReverted = Effect.fnUntraced(function* (
  deps: SavedSessionsActionDeps,
  userId: string,
  key: string,
  removed: SavedSession[],
  start: number,
) {
  const outbox = yield* storedOutbox(userId);
  if (!deps.isActive(userId)) return;
  const current = yield* deps.readStoredSessions();
  const kept = new Set(current.map(({ id }) => id));
  const missing = removed.filter(({ id }) => !kept.has(id));
  const deliveries = deliveriesSince(userId, start);
  const refused = deliveries.findIndex((entry) => entry.kind === 'refused' && entry.target === key);
  yield* deps.commitSessions(mergeServerSessions([...current, ...missing], outbox, deliveries.slice(refused + 1)));
});

const removalSynced = Effect.fnUntraced(function* (
  deps: SavedSessionsActionDeps,
  userId: string,
  key: string,
  rev: number | null,
  removed: SavedSession[],
) {
  const start = currentDeliverySeq();
  if (rev === null || !(yield* queuedSynced(deps)).has(rev)) return true;
  yield* inTurn(deps.queue, refusedRemovalReverted(deps, userId, key, removed, start));
  return false;
});

const removalStaged = Effect.fnUntraced(function* (
  deps: SavedSessionsActionDeps,
  userId: string,
  sessionId: string,
  options: SessionEditOptions | undefined,
) {
  const current = yield* sessionsRecovered(deps, userId);
  const found = current.find((session) => session.id === sessionId);
  const meet = found?.meet ?? (yield* storedOutbox(userId)).sessions[sessionId]?.meet;
  if (!meet) {
    yield* sessionEditsRecorded(userId, [sessionId], options?.editedAtMs);
    return null;
  }
  if (yield* wasEditedLater(userId, sessionId, meet, options)) return false;
  const edit = { ids: [sessionId], at: options?.editedAtMs ?? Date.now() };
  const next = current.filter((session) => session.id !== sessionId);
  const queued = sessionDeleteQueued(userId, sessionId, meet, edit);
  const rev = yield* editStaged(deps, userId, next, edit, queued, options?.editedAtMs !== undefined);
  return { rev, found };
});

export const sessionRemoved = Effect.fnUntraced(
  function* (deps: SavedSessionsActionDeps, sessionId: string, options?: SessionEditOptions) {
    const { userId } = deps;
    if (!userId) return false;

    const staged = yield* inTurn(deps.queue, removalStaged(deps, userId, sessionId, options));
    if (!staged) return staged === null;
    if (staged.rev === null) return options?.editedAtMs === undefined;
    return yield* removalSynced(deps, userId, sessionId, staged.rev, staged.found ? [staged.found] : []);
  },
  bugsAsFailures,
  Effect.catch(loggedAs(false, 'Error removing session:')),
);

export interface SaveSessionsResult {
  total: number;
  saved: number;
}

const batchStaged = Effect.fnUntraced(function* (deps: SavedSessionsActionDeps, userId: string, rows: SavedSession[]) {
  const { saves, next } = mergeSessionBatch(yield* sessionsRecovered(deps, userId), rows);
  const edit = { ids: rows.map((row) => row.id), at: Date.now() };
  const queued = sessionBatchQueued(userId, saves.map((save) => save.updatedSession), edit);
  return { saves, revs: yield* editStaged(deps, userId, next, edit, queued) };
});

const batchSaved = Effect.fnUntraced(function* (deps: SavedSessionsActionDeps, userId: string, rows: SavedSession[]) {
  const { saves, revs } = yield* inTurn(deps.queue, batchStaged(deps, userId, rows));
  for (const save of saves) captureSessionSaved(save.updatedSession, save.isUpdate);
  if (!revs) return rows.length;
  const refused = yield* savesSynced(deps, userId, saves.map((save, index) => ({ ...save, rev: revs[index]! })));
  return rows.length - refused.length;
});

const NOTHING_SAVED: SaveSessionsResult = { total: 0, saved: 0 };

const notSaved = loggedAs(0, 'Error saving sessions:');

export const athletesSaved = Effect.fnUntraced(
  function* (deps: SavedSessionsActionDeps, athletes: LiftResult[], meet: MeetName, scheduleOverride?: ScheduleType) {
    const { userId } = deps;
    if (!userId) return NOTHING_SAVED;
    const schedule = scheduleOverride?.length ? scheduleOverride : (yield* latestSchedule(meet)).schedule;
    const rows = sessionsFromAthletes(athletes, meet, schedule);
    const total = rows.length;
    if (total === 0) return NOTHING_SAVED;
    return { total, saved: yield* batchSaved(deps, userId, rows).pipe(bugsAsFailures, Effect.catch(notSaved)) };
  },
  bugsAsFailures,
  Effect.catch((failure) => notSaved(failure).pipe(Effect.as(NOTHING_SAVED))),
);

export function describeSaveSessionsFailure(result: SaveSessionsResult): string | null {
  if (result.total > 0 && result.saved === result.total) return null;
  if (result.total === 0) return 'There are no sessions to save.';
  if (result.saved === 0) return 'Failed to save sessions.';
  return `Saved ${result.saved} of ${result.total} sessions. The rest could not be saved.`;
}

const resetStaged = Effect.fnUntraced(function* (deps: SavedSessionsActionDeps, userId: string, target: MeetName | null) {
  const current = yield* sessionsRecovered(deps, userId);
  const edit = { reset: target, at: Date.now() };
  const next = target ? current.filter((session) => session.meet !== target) : [];
  const rev = yield* editStaged(deps, userId, next, edit, resetQueued(userId, target, edit));
  return { rev, removed: current.filter((session) => !target || session.meet === target) };
});

export const sessionsReset = Effect.fnUntraced(
  function* (deps: SavedSessionsActionDeps, meet?: MeetName) {
    const { userId } = deps;
    if (!userId) return false;
    const target = meet ?? null;
    const { rev, removed } = yield* inTurn(deps.queue, resetStaged(deps, userId, target));
    return yield* removalSynced(deps, userId, target ?? RESET_ALL_MEETS, rev, removed);
  },
  bugsAsFailures,
  Effect.catch(loggedAs(false, 'Error resetting sessions:')),
);
