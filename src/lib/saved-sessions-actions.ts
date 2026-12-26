import { LiftResult } from '@/data/types/athletes';
import { MeetName } from '@/data/types/meet';
import { readLatestSchedule } from '@/lib/database/latest-schedule';
import { fetchSavedSessions } from '@/lib/api/saved-sessions-api';
import { posthog } from '@/lib/posthog';
import {
  mergeSessionBatch,
  revertRefusedSave,
  sessionsFromAthletes,
  upsertSession,
} from '@/lib/saved-sessions-list';
import {
  type FlushResult,
  markResetPending,
  markSessionBatch,
  markSessionDelete,
  markSessionPut,
  readOutbox,
  requeueDamagedChanges,
  tokenBelongsTo,
} from '@/lib/saved-sessions-outbox';
import {
  hasEditSince,
  readSessionEditTimes,
} from '@/lib/session-edit-times';
import type { SerialQueue } from '@/lib/saved-sessions-queue';
import { isQueueDamaged } from '@/lib/saved-sessions-storage';
import type { SavedSession } from '@/lib/saved-sessions-store';
import type { Schedule as ScheduleType } from '@/types/schedule';

export interface SavedSessionsActionDeps {
  getToken: () => Promise<string | null>;
  userId: string | null;
  queue: SerialQueue;
  readStoredSessions: () => Promise<SavedSession[]>;
  publishSessions: (userId: string, nextSessions: SavedSession[]) => void;
  commitSessions: (nextSessions: SavedSession[]) => Promise<void>;
  syncOutbox: () => Promise<FlushResult | null>;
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
  posthog.capture('session_saved', {
    meet: session.meet,
    session_number: session.sessionNumber,
    platform: session.platform,
    weight_class: session.weightClass,
    is_update: isUpdate,
    athlete_count: session.athleteNames?.length ?? 0,
  });
}

async function wasEditedLater(
  userId: string,
  sessionId: string,
  meet: MeetName,
  options: SessionEditOptions | undefined,
): Promise<boolean> {
  if (options?.editedAtMs === undefined) return false;
  return hasEditSince(await readSessionEditTimes(userId), sessionId, meet, options.editedAtMs);
}

async function revertRefusedSaves(
  deps: SavedSessionsActionDeps,
  userId: string,
  saves: readonly RecordedSave[],
  flush: FlushResult | null,
): Promise<RecordedSave[]> {
  const refused = saves.filter(
    (save) => flush?.rejected.get(save.updatedSession.id) === save.rev,
  );
  if (refused.length === 0) return refused;
  for (const save of refused) {
    console.error(`Saved sessions: server refused ${save.updatedSession.id}`);
  }
  await deps.queue.run(async () => {
    const outbox = await readOutbox(userId);
    let sessions = await deps.readStoredSessions();
    let changed = false;
    for (const save of refused) {
      if (outbox.sessions[save.updatedSession.id]) continue;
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
      if (await wasEditedLater(userId, session.id, session.meet, options)) return null;
      const storedSessions = await deps.readStoredSessions();
      const upsert = upsertSession(storedSessions, session);
      const rev = await markSessionPut(userId, upsert.updatedSession, upsert.nextSessions, options?.editedAtMs);
      deps.publishSessions(userId, upsert.nextSessions);
      return {
        updatedSession: upsert.updatedSession,
        previousSession: upsert.previousSession,
        isUpdate: upsert.isUpdate,
        rev,
      };
    });
    if (!recorded) return false;
    const { isUpdate, ...save } = recorded;

    if (!options?.silent) captureSessionSaved(save.updatedSession, isUpdate);

    const flush = await deps.syncOutbox();
    const refused = await revertRefusedSaves(deps, userId, [save], flush);
    return refused.length === 0;
  } catch (error) {
    console.error('Error saving session:', error);
    return false;
  }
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
      const currentSessions = await deps.readStoredSessions();
      const found = currentSessions.find(session => session.id === sessionId);
      const meet = found?.meet ?? (await readOutbox(userId)).sessions[sessionId]?.meet;
      if (meet && (await wasEditedLater(userId, sessionId, meet, options))) return false;
      if (meet) {
        const next = currentSessions.filter(session => session.id !== sessionId);
        await markSessionDelete(userId, sessionId, meet, next, options?.editedAtMs);
        deps.publishSessions(userId, next);
      }
      return true;
    });
    if (!removed) return false;

    await deps.syncOutbox();

    return true;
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
      const { saves, next } = mergeSessionBatch(await deps.readStoredSessions(), rows);
      const recorded = await markSessionBatch(userId, saves, next);
      deps.publishSessions(userId, next);
      return recorded;
    });
    for (const save of recorded) captureSessionSaved(save.updatedSession, save.isUpdate);

    const flush = await deps.syncOutbox();
    const refused = await revertRefusedSaves(deps, userId, recorded, flush);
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

async function serverSaveTimes({ getToken }: SavedSessionsActionDeps, userId: string): Promise<Map<string, number>> {
  const token = await getToken();
  if (!token || !tokenBelongsTo(token, userId)) throw new Error('Saved sessions: sign in to rebuild a damaged queue');
  return new Map((await fetchSavedSessions(token)).map((row) => [row.session_id, row.updated_at]));
}

export async function resetAllSessions(
  deps: SavedSessionsActionDeps,
  meet?: MeetName,
): Promise<boolean> {
  const { userId } = deps;
  if (!userId) return false;
  const target = meet ?? null;
  try {
    const savedOnServer = target && (await isQueueDamaged(userId)) ? await serverSaveTimes(deps, userId) : new Map<string, number>();
    await deps.queue.run(async () => {
      await requeueDamagedChanges(userId, savedOnServer);
      const currentSessions = await deps.readStoredSessions();
      const next = target ? currentSessions.filter(s => s.meet !== target) : [];
      await markResetPending(userId, target, next);
      deps.publishSessions(userId, next);
    });
    await deps.syncOutbox();
    return true;
  } catch (error) {
    console.error('Error resetting sessions:', error);
    return false;
  }
}
