import { LiftResult } from '@/data/types/athletes';
import { MeetName } from '@/data/types/meet';
import { readLatestSchedule } from '@/lib/database/latest-schedule';
import { promised } from '@/lib/effects';
import { posthog } from '@/lib/posthog';
import {
  mergeWithStoredSession,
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
import type { SerialQueue } from '@/lib/saved-sessions-queue';
import { type LocalEdit, type SavedSession, UnconfirmedSessionWrite } from '@/lib/saved-sessions-store';
import type { Schedule as ScheduleType } from '@/types/schedule';

export interface SavedSessionsActionDeps {
  userId: string | null;
  queue: SerialQueue;
  isActive: (userId: string) => boolean;
  publishPending: (sessions: SavedSession[]) => void;
  readStoredSessions: (force?: boolean) => Promise<SavedSession[]>;
  commitSessions: (nextSessions: SavedSession[]) => Promise<void>;
  syncOutbox: () => Promise<FlushResult | null>;
  reloadWithoutPruning: () => void;
  unconfirmedEdits: Map<string, () => Promise<unknown>>;
}

async function projectEdit(
  deps: SavedSessionsActionDeps,
  userId: string,
  sessions: SavedSession[],
  edit: LocalEdit,
  nextRev: number,
  isRetry = false,
): Promise<boolean> {
  try {
    if (!deps.isActive(userId)) return false;
    await deps.commitSessions(sessions);
    if (!deps.isActive(userId)) return false;
    try {
      if ('ids' in edit) await promised(sessionEditsRecorded(userId, edit.ids, edit.at));
      else await promised(sessionsResetRecorded(userId, edit.reset, edit.at));
    } catch (error) {
      if (!isRetry) throw error;
      console.error('Saved sessions: could not record when an edit happened; sending it anyway', error);
    }
    await promised(localEditFinished(userId, nextRev));
    return true;
  } catch (error) {
    console.error('Saved sessions: queued edit still needs local sync', error);
    if (deps.isActive(userId)) deps.publishPending(sessions);
    return false;
  }
}

async function stageEdit<T extends number | number[]>(
  deps: SavedSessionsActionDeps,
  userId: string,
  sessions: SavedSession[],
  edit: LocalEdit,
  enqueue: () => Promise<T>,
  isSentAgain = false,
): Promise<T | null> {
  if (!deps.isActive(userId)) throw new Error('Saved sessions: account changed');
  let revisions: T;
  try {
    revisions = await enqueue();
  } catch (error) {
    if (!(error instanceof UnconfirmedSessionWrite)) throw error;
    if (!isSentAgain) deps.unconfirmedEdits.set(userId, enqueue);
    if (deps.isActive(userId)) deps.publishPending(sessions);
    return null;
  }
  const last = typeof revisions === 'number' ? revisions : revisions[revisions.length - 1]!;
  await projectEdit(deps, userId, sessions, edit, last + 1);
  return revisions;
}

async function queueUnconfirmedEdit(deps: SavedSessionsActionDeps, userId: string): Promise<void> {
  const enqueue = deps.unconfirmedEdits.get(userId);
  if (!enqueue || !deps.isActive(userId)) return;
  if (!(await promised(storedOutbox(userId))).local) await enqueue();
  deps.unconfirmedEdits.delete(userId);
}

export async function recoverSessions(
  deps: SavedSessionsActionDeps,
  userId: string,
  force = false,
): Promise<SavedSession[]> {
  await queueUnconfirmedEdit(deps, userId);
  const [stored, outbox] = await Promise.all([deps.readStoredSessions(force), promised(storedOutbox(userId))]);
  if (!deps.isActive(userId)) throw new Error('Saved sessions: account changed');
  if (!outbox.local) {
    if (!outbox.marksLocalEdits) await promised(uncommittedRemovalsDiscarded(userId, outbox, stored));
    const queued = outbox.marksLocalEdits ? outbox : await promised(storedOutbox(userId));
    return countPendingWrites(queued) > 0 ? mergeServerSessions(stored, queued) : stored;
  }
  const sessions = mergeServerSessions(stored, outbox);
  if (!(await projectEdit(deps, userId, sessions, outbox.local, outbox.nextRev, true))) {
    throw new Error('Saved sessions: local sync pending');
  }
  return sessions;
}

const MAX_EDIT_WAITS = 5;

async function syncQueued(deps: SavedSessionsActionDeps): Promise<ReadonlySet<number>> {
  const rejected = new Set<number>();
  let isRefusalUnsettled = false;
  try {
    for (let attempt = 0; attempt < MAX_EDIT_WAITS; attempt += 1) {
      const flush = await deps.syncOutbox();
      for (const rev of flush?.rejected ?? []) rejected.add(rev);
      if (!flush?.waitingForEdit) break;
      await deps.queue.run(async () => undefined);
    }
    isRefusalUnsettled = deps.userId !== null && (await promised(storedOutbox(deps.userId))).refusedRev !== undefined;
  } catch (error) {
    console.error('Saved sessions: sync failed after queueing', error);
  }
  if (rejected.size > 0 || isRefusalUnsettled) deps.reloadWithoutPruning();
  return rejected;
}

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

async function wasEditedLater(
  userId: string,
  sessionId: string,
  meet: MeetName,
  options: SessionEditOptions | undefined,
): Promise<boolean> {
  if (options?.editedAtMs === undefined) return false;
  return hasEditSince(await promised(sessionEditTimes(userId)), sessionId, meet, options.editedAtMs);
}

async function syncSaves(
  deps: SavedSessionsActionDeps,
  userId: string,
  saves: readonly RecordedSave[],
): Promise<RecordedSave[]> {
  const rejected = await syncQueued(deps);
  const refused = saves.filter((save) => rejected.has(save.rev));
  if (refused.length === 0) return refused;
  for (const save of refused) {
    console.error(`Saved sessions: server refused ${save.updatedSession.id}`);
  }
  await deps.queue.run(async () => {
    const outbox = await promised(storedOutbox(userId));
    if (!deps.isActive(userId)) return;
    let sessions = await deps.readStoredSessions();
    let changed = false;
    for (const save of refused) {
      if ((outbox.sessions[save.updatedSession.id]?.rev ?? 0) > save.rev) continue;
      const next = revertRefusedSave(sessions, save.updatedSession, save.previousSession);
      if (next) {
        sessions = next;
        changed = true;
      }
    }
    if (changed) await deps.commitSessions(sessions);
  });
  return refused;
}

export async function saveSession(
  deps: SavedSessionsActionDeps,
  session: SavedSession,
  options?: SaveSessionOptions,
): Promise<boolean> {
  if (!session.meet) {
    if (deps.userId) console.error('Cannot save session without meet information');
    return false;
  }
  const { userId, queue } = deps;
  if (!userId) return false;

  try {
    const recorded = await queue.run(async () => {
      const storedSessions = await recoverSessions(deps, userId);
      if (await wasEditedLater(userId, session.id, session.meet, options)) return null;
      const upsert = upsertSession(storedSessions, session);
      const edit = { ids: [session.id], at: options?.editedAtMs ?? Date.now() };
      const rev = await stageEdit(deps, userId, upsert.nextSessions, edit, () =>
        promised(sessionPutQueued(userId, upsert.updatedSession, edit)), options?.editedAtMs !== undefined);
      return {
        updatedSession: upsert.updatedSession,
        previousSession: upsert.previousSession,
        isUpdate: upsert.isUpdate,
        rev,
      };
    });
    if (!recorded) return false;
    const { isUpdate, rev, ...save } = recorded;

    if (!options?.silent) captureSessionSaved(save.updatedSession, isUpdate);

    if (rev === null) return options?.editedAtMs === undefined;
    const refused = await syncSaves(deps, userId, [{ ...save, rev }]);
    return refused.length === 0;
  } catch (error) {
    console.error('Error saving session:', error);
    return false;
  }
}

async function syncRemoval(
  deps: SavedSessionsActionDeps,
  userId: string,
  key: string,
  rev: number | null,
  removed: SavedSession[],
): Promise<boolean> {
  const start = currentDeliverySeq();
  if (rev === null || !(await syncQueued(deps)).has(rev)) return true;
  await deps.queue.run(async () => {
    const outbox = await promised(storedOutbox(userId));
    if (!deps.isActive(userId)) return;
    const current = await deps.readStoredSessions();
    const kept = new Set(current.map(({ id }) => id));
    const missing = removed.filter(({ id }) => !kept.has(id));
    const deliveries = deliveriesSince(userId, start);
    const refused = deliveries.findIndex((entry) => entry.kind === 'refused' && entry.target === key);
    await deps.commitSessions(mergeServerSessions([...current, ...missing], outbox, deliveries.slice(refused + 1)));
  });
  return false;
}

export async function removeSession(
  deps: SavedSessionsActionDeps,
  sessionId: string,
  options?: SessionEditOptions,
): Promise<boolean> {
  const { userId } = deps;
  if (!userId) return false;

  try {
    const removed = await deps.queue.run(async () => {
      const currentSessions = await recoverSessions(deps, userId);
      const found = currentSessions.find(session => session.id === sessionId);
      const meet = found?.meet ?? (await promised(storedOutbox(userId))).sessions[sessionId]?.meet;
      if (!meet) {
        await promised(sessionEditsRecorded(userId, [sessionId], options?.editedAtMs));
        return null;
      }
      if (await wasEditedLater(userId, sessionId, meet, options)) return false;
      const edit = { ids: [sessionId], at: options?.editedAtMs ?? Date.now() };
      const next = currentSessions.filter(session => session.id !== sessionId);
      const rev = await stageEdit(deps, userId, next, edit, () =>
        promised(sessionDeleteQueued(userId, sessionId, meet, edit)), options?.editedAtMs !== undefined);
      return { rev, found };
    });
    if (!removed) return removed === null;
    if (removed.rev === null) return options?.editedAtMs === undefined;
    return await syncRemoval(deps, userId, sessionId, removed.rev, removed.found ? [removed.found] : []);
  } catch (error) {
    console.error('Error removing session:', error);
    return false;
  }
}

export interface SaveSessionsResult {
  total: number;
  saved: number;
}

export async function saveAllFromAthletes(
  deps: SavedSessionsActionDeps,
  athletes: LiftResult[],
  meet: MeetName,
  scheduleOverride?: ScheduleType,
): Promise<SaveSessionsResult> {
  const { userId } = deps;
  if (!userId) return { total: 0, saved: 0 };

  let total = 0;
  try {
    let schedule = scheduleOverride ?? [];

    if (schedule.length === 0) ({ schedule } = await readLatestSchedule(meet));

    const rows = sessionsFromAthletes(athletes, meet, schedule);
    total = rows.length;
    if (total === 0) return { total, saved: 0 };

    const recorded = await deps.queue.run(async () => {
      let sessions = await recoverSessions(deps, userId);
      const saves = rows.map((row) => {
        const upsert = upsertSession(sessions, mergeWithStoredSession(row, sessions));
        sessions = upsert.nextSessions;
        const { updatedSession, previousSession, isUpdate } = upsert;
        return { updatedSession, previousSession, isUpdate };
      });
      const edit = { ids: rows.map((row) => row.id), at: Date.now() };
      const revs = await stageEdit(deps, userId, sessions, edit, () =>
        promised(sessionBatchQueued(userId, saves.map((save) => save.updatedSession), edit)));
      return { saves, revs };
    });
    const { saves, revs } = recorded;
    for (const save of saves) captureSessionSaved(save.updatedSession, save.isUpdate);

    if (!revs) return { total, saved: total };
    const refused = await syncSaves(deps, userId, saves.map((save, index) => ({ ...save, rev: revs[index]! })));
    return { total, saved: total - refused.length };
  } catch (error) {
    console.error('Error saving sessions:', error);
    return { total, saved: 0 };
  }
}

export function describeSaveSessionsFailure(result: SaveSessionsResult): string | null {
  if (result.total > 0 && result.saved === result.total) return null;
  if (result.total === 0) return 'There are no sessions to save.';
  if (result.saved === 0) return 'Failed to save sessions.';
  return `Saved ${result.saved} of ${result.total} sessions. The rest could not be saved.`;
}

export async function resetAllSessions(
  deps: SavedSessionsActionDeps,
  meet?: MeetName,
): Promise<boolean> {
  const { userId } = deps;
  if (!userId) return false;
  const target = meet ?? null;
  try {
    const reset = await deps.queue.run(async () => {
      const currentSessions = await recoverSessions(deps, userId);
      const edit = { reset: target, at: Date.now() };
      const next = target ? currentSessions.filter(s => s.meet !== target) : [];
      const rev = await stageEdit(deps, userId, next, edit, () => promised(resetQueued(userId, target, edit)));
      return { rev, removed: currentSessions.filter(s => !target || s.meet === target) };
    });
    return await syncRemoval(deps, userId, target ?? RESET_ALL_MEETS, reset.rev, reset.removed);
  } catch (error) {
    console.error('Error resetting sessions:', error);
    return false;
  }
}
