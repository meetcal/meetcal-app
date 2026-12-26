import { readWriteRevision, type WriteRevision as SavedSessionWriteRevision } from '../../../convex/lib/savedSessionWrites';
import { assertArray, assertHasFields, assertObject } from '@/lib/api/api-validators';
import { requireToken, userCall } from '@/lib/api/meetcal-api';
import { isRecord } from '@/lib/is-record';

export type ApiSavedSession = {
  session_id: string;
  meet: string;
  session_number: number;
  platform: string;
  weight_class?: string | null;
  start_time?: string | null;
  date?: string | null;
  notes?: string | null;
  athlete_names: string[];
  updated_at: number;
};

const isUnusableNumber = (value: unknown): boolean => typeof value === 'number' && (!Number.isInteger(value) || value < 1);

function readApiSavedSession(row: unknown, index: number): ApiSavedSession {
  const obj = assertHasFields(row, `/users/me/saved-sessions[${index}]`, [
    'session_id',
    'meet',
    'session_number',
    'platform',
    'athlete_names',
    'updated_at',
  ]);
  if (typeof obj.session_id !== 'string' || obj.session_id.trim().length === 0) {
    throw new Error(`/users/me/saved-sessions[${index}] has invalid session_id`);
  }
  if (typeof obj.meet !== 'string' || obj.meet.trim().length === 0) {
    throw new Error(`/users/me/saved-sessions[${index}] has invalid meet`);
  }
  if (typeof obj.session_number !== 'number') {
    throw new Error(`/users/me/saved-sessions[${index}] has invalid session_number`);
  }
  if (typeof obj.platform !== 'string' || obj.platform.trim().length === 0) {
    throw new Error(`/users/me/saved-sessions[${index}] has invalid platform`);
  }
  if (!Array.isArray(obj.athlete_names) || !obj.athlete_names.every((name) => typeof name === 'string')) {
    throw new Error(`/users/me/saved-sessions[${index}] has invalid athlete_names`);
  }
  if (typeof obj.updated_at !== 'number' || !Number.isFinite(obj.updated_at)) {
    throw new Error(`/users/me/saved-sessions[${index}] has invalid updated_at`);
  }
  return {
    session_id: obj.session_id,
    meet: obj.meet,
    session_number: obj.session_number,
    platform: obj.platform,
    weight_class: typeof obj.weight_class === 'string' ? obj.weight_class : null,
    start_time: typeof obj.start_time === 'string' ? obj.start_time : null,
    date: typeof obj.date === 'string' ? obj.date : null,
    notes: typeof obj.notes === 'string' ? obj.notes : null,
    athlete_names: obj.athlete_names,
    updated_at: obj.updated_at,
  };
}

export async function fetchSavedSessions(token: string): Promise<ApiSavedSession[]> {
  const authToken = requireToken(token, 'fetchSavedSessions');
  const response = await userCall('/users/me/saved-sessions', 'users:savedSessions', 'query', authToken);
  assertObject(response, '/users/me/saved-sessions');
  const sessions = assertArray(
    (response as { sessions?: unknown }).sessions,
    '/users/me/saved-sessions.sessions',
  );
  return sessions.flatMap((row, index) => {
    if (isRecord(row) && isUnusableNumber(row.session_number)) {
      console.error(`/users/me/saved-sessions[${index}] has no usable session number; leaving it out`);
      return [];
    }
    return [readApiSavedSession(row, index)];
  });
}

export type { SavedSessionWriteRevision };

type Acknowledgement = { superseded?: boolean };

function readOrder(ack: Record<string, unknown>): Acknowledgement {
  if (ack.superseded !== undefined && typeof ack.superseded !== 'boolean') {
    throw new Error('Invalid saved session acknowledgement');
  }
  return ack.superseded ? { superseded: true } : {};
}

function writeRevisionArgs(
  revision: SavedSessionWriteRevision | undefined,
  label: string,
): Partial<SavedSessionWriteRevision> {
  if (revision === undefined) return {};
  const order = readWriteRevision(revision);
  if (typeof order === 'string' || !order) throw new Error(`${label} requires a valid write revision (${order})`);
  return order;
}

export async function putSavedSession(
  token: string,
  sessionId: string,
  body: {
    meet: string;
    session_number: number;
    platform: string;
    weight_class?: string;
    start_time?: string;
    date?: string;
    notes?: string;
    athlete_names?: string[];
  },
  revision?: SavedSessionWriteRevision,
): Promise<Acknowledgement & { session_id: string; updated_at: number }> {
  const authToken = requireToken(token, 'putSavedSession');
  const order = writeRevisionArgs(revision, 'putSavedSession');
  const row = assertHasFields(
    await userCall(`/users/me/saved-sessions/${sessionId}`, 'users:putSavedSession', 'mutation', authToken, {
      sessionId,
      ...body,
      ...order,
    }),
    'putSavedSession',
    ['session_id', 'updated_at'],
  );
  if (row.session_id !== sessionId || typeof row.updated_at !== 'number' || !Number.isFinite(row.updated_at)) {
    throw new Error('putSavedSession returned an invalid payload');
  }
  return { session_id: row.session_id, updated_at: row.updated_at, ...readOrder(row) };
}

export async function deleteSavedSession(
  token: string,
  sessionId: string,
  revision?: SavedSessionWriteRevision,
): Promise<Acknowledgement & { deleted: boolean }> {
  const authToken = requireToken(token, 'deleteSavedSession');
  const order = writeRevisionArgs(revision, 'deleteSavedSession');
  const row = await userCall(
    `/users/me/saved-sessions/${sessionId}`,
    'users:deleteSavedSession',
    'mutation',
    authToken,
    { sessionId, ...order },
  );
  const ack = assertHasFields(row, 'deleteSavedSession', ['deleted']);
  if (typeof ack.deleted !== 'boolean') {
    throw new Error('deleteSavedSession returned an invalid payload');
  }
  return { deleted: ack.deleted, ...readOrder(ack) };
}

export async function deleteSavedSessions(
  token: string,
  meet?: string,
  revision?: SavedSessionWriteRevision,
): Promise<Acknowledgement & { deleted_count: number }> {
  const authToken = requireToken(token, 'deleteSavedSessions');
  const order = writeRevisionArgs(revision, 'deleteSavedSessions');
  const row = await userCall('/users/me/saved-sessions', 'users:deleteSavedSessions', 'mutation', authToken, {
    meet,
    ...order,
  });
  const ack = assertHasFields(row, 'deleteSavedSessions', ['deleted_count']);
  if (typeof ack.deleted_count !== 'number' || !Number.isSafeInteger(ack.deleted_count) || ack.deleted_count < 0) {
    throw new Error('deleteSavedSessions returned an invalid payload');
  }
  return { deleted_count: ack.deleted_count, ...readOrder(ack) };
}
