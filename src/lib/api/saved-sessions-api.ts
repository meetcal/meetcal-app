import * as Effect from 'effect/Effect';

import { assertArray, assertHasFields, assertObject } from '@/lib/api/api-validators';
import { reading, requested, requireToken } from '@/lib/api/meetcal-api';
import type { ApiCall } from '@/lib/api/transport';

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

function readApiSavedSession(row: unknown, index: number): ApiSavedSession {
  const obj = assertHasFields(row, `/users/me/saved-sessions[${index}]`, [
    'session_id',
    'meet',
    'session_number',
    'platform',
    'athlete_names',
    'updated_at',
  ]);
  if (typeof obj.session_id !== 'string' || obj.session_id.length === 0) {
    throw new Error(`/users/me/saved-sessions[${index}] has invalid session_id`);
  }
  if (typeof obj.meet !== 'string' || obj.meet.length === 0) {
    throw new Error(`/users/me/saved-sessions[${index}] has invalid meet`);
  }
  if (typeof obj.session_number !== 'number' || !Number.isFinite(obj.session_number)) {
    throw new Error(`/users/me/saved-sessions[${index}] has invalid session_number`);
  }
  if (typeof obj.platform !== 'string') {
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

export interface SavedSessionWriteRevision {
  device: string;
  rev: number;
}

export const MAX_SAVED_SESSION_DEVICE_LEN = 64;

function writeRevisionArgs(
  revision: SavedSessionWriteRevision | undefined,
  label: string,
): Partial<SavedSessionWriteRevision> {
  if (revision === undefined) return {};
  const { device, rev } = revision;
  if (typeof device !== 'string' || device.trim() === '' || Array.from(device).length > MAX_SAVED_SESSION_DEVICE_LEN) {
    throw new Error(`${label} requires a device id of 1 to ${MAX_SAVED_SESSION_DEVICE_LEN} characters`);
  }
  if (typeof rev !== 'number' || !Number.isSafeInteger(rev) || rev < 1) {
    throw new Error(`${label} requires a rev that is a whole number from 1`);
  }
  return { device, rev };
}

type SavedSessionsCall = Pick<ApiCall, 'path' | 'fn' | 'args'>;

const written = Effect.fnUntraced(function* (
  label: string,
  token: string,
  call: SavedSessionsCall,
  revision: SavedSessionWriteRevision | undefined,
) {
  const authToken = yield* reading(() => requireToken(token, label));
  const order = yield* reading(() => writeRevisionArgs(revision, label));
  return yield* requested({ ...call, kind: 'mutation', args: { ...call.args, ...order }, token: authToken });
});

const LIST_PATH = '/users/me/saved-sessions';

function readSavedSessionRows(response: unknown): ApiSavedSession[] {
  assertObject(response, LIST_PATH);
  return assertArray(response.sessions, `${LIST_PATH}.sessions`).map(readApiSavedSession);
}

export const savedSessionRows = Effect.fnUntraced(function* (token: string) {
  const authToken = yield* reading(() => requireToken(token, 'fetchSavedSessions'));
  const response = yield* requested({ path: LIST_PATH, fn: 'users:savedSessions', kind: 'query', args: {}, token: authToken });
  return yield* reading(() => readSavedSessionRows(response));
});

function readPutReceipt(response: unknown): { session_id: string; updated_at: number } {
  const row = assertHasFields(response, 'putSavedSession', ['session_id', 'updated_at']);
  if (typeof row.session_id !== 'string' || typeof row.updated_at !== 'number') {
    throw new Error('putSavedSession returned an invalid payload');
  }
  return { session_id: row.session_id, updated_at: row.updated_at };
}

export const savedSessionPut = (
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
) =>
  written(
    'putSavedSession',
    token,
    { path: `${LIST_PATH}/${sessionId}`, fn: 'users:putSavedSession', args: { sessionId, ...body } },
    revision,
  ).pipe(Effect.flatMap((response) => reading(() => readPutReceipt(response))));

function readDeleteReceipt(response: unknown): { deleted: boolean } {
  const { deleted } = assertHasFields(response, 'deleteSavedSession', ['deleted']);
  if (typeof deleted !== 'boolean') throw new Error('deleteSavedSession returned an invalid payload');
  return { deleted };
}

export const savedSessionDeleted = (token: string, sessionId: string, revision?: SavedSessionWriteRevision) =>
  written(
    'deleteSavedSession',
    token,
    { path: `${LIST_PATH}/${sessionId}`, fn: 'users:deleteSavedSession', args: { sessionId } },
    revision,
  ).pipe(Effect.flatMap((response) => reading(() => readDeleteReceipt(response))));

function readDeleteAllReceipt(response: unknown): { deleted_count: number } {
  const { deleted_count: count } = assertHasFields(response, 'deleteSavedSessions', ['deleted_count']);
  if (typeof count !== 'number' || !Number.isFinite(count)) {
    throw new Error('deleteSavedSessions returned an invalid payload');
  }
  return { deleted_count: count };
}

export const savedSessionsDeleted = (token: string, meet?: string, revision?: SavedSessionWriteRevision) =>
  written('deleteSavedSessions', token, { path: LIST_PATH, fn: 'users:deleteSavedSessions', args: { meet } }, revision).pipe(
    Effect.flatMap((response) => reading(() => readDeleteAllReceipt(response))),
  );
