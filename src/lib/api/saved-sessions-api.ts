import * as Effect from 'effect/Effect';

import { readWriteRevision, type WriteRevision as SavedSessionWriteRevision } from '../../../convex/lib/savedSessionWrites';
import { assertArray, assertHasFields, assertObject } from '@/lib/api/api-validators';
import { reading, requested, requireToken } from '@/lib/api/meetcal-api';
import type { ApiCall } from '@/lib/api/transport';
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

export type { SavedSessionWriteRevision };

export type WriteReceipt = { superseded?: boolean };

function readOrder({ superseded }: Record<string, unknown>): WriteReceipt {
  if (superseded !== undefined && typeof superseded !== 'boolean') {
    throw new Error('Invalid saved session acknowledgement');
  }
  return superseded ? { superseded } : {};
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
  return assertArray(response.sessions, `${LIST_PATH}.sessions`).flatMap((row, index) => {
    if (isRecord(row) && isUnusableNumber(row.session_number)) {
      console.error(`${LIST_PATH}[${index}] has no usable session number; leaving it out`);
      return [];
    }
    return [readApiSavedSession(row, index)];
  });
}

export const savedSessionRows = Effect.fnUntraced(function* (token: string) {
  const authToken = yield* reading(() => requireToken(token, 'fetchSavedSessions'));
  const response = yield* requested({ path: LIST_PATH, fn: 'users:savedSessions', kind: 'query', args: {}, token: authToken });
  return yield* reading(() => readSavedSessionRows(response));
});

function readPutReceipt(response: unknown, sessionId: string): WriteReceipt & { session_id: string; updated_at: number } {
  const row = assertHasFields(response, 'putSavedSession', ['session_id', 'updated_at']);
  if (row.session_id !== sessionId || typeof row.updated_at !== 'number' || !Number.isFinite(row.updated_at)) {
    throw new Error('putSavedSession returned an invalid payload');
  }
  return { session_id: row.session_id, updated_at: row.updated_at, ...readOrder(row) };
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
  ).pipe(Effect.flatMap((response) => reading(() => readPutReceipt(response, sessionId))));

function readDeleteReceipt(response: unknown): WriteReceipt & { deleted: boolean } {
  const receipt = assertHasFields(response, 'deleteSavedSession', ['deleted']);
  if (typeof receipt.deleted !== 'boolean') throw new Error('deleteSavedSession returned an invalid payload');
  return { deleted: receipt.deleted, ...readOrder(receipt) };
}

export const savedSessionDeleted = (token: string, sessionId: string, revision?: SavedSessionWriteRevision) =>
  written(
    'deleteSavedSession',
    token,
    { path: `${LIST_PATH}/${sessionId}`, fn: 'users:deleteSavedSession', args: { sessionId } },
    revision,
  ).pipe(Effect.flatMap((response) => reading(() => readDeleteReceipt(response))));

function readDeleteAllReceipt(response: unknown): WriteReceipt & { deleted_count: number } {
  const receipt = assertHasFields(response, 'deleteSavedSessions', ['deleted_count']);
  const count = receipt.deleted_count;
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
    throw new Error('deleteSavedSessions returned an invalid payload');
  }
  return { deleted_count: count, ...readOrder(receipt) };
}

export const savedSessionsDeleted = (token: string, meet?: string, revision?: SavedSessionWriteRevision) =>
  written('deleteSavedSessions', token, { path: LIST_PATH, fn: 'users:deleteSavedSessions', args: { meet } }, revision).pipe(
    Effect.flatMap((response) => reading(() => readDeleteAllReceipt(response))),
  );
