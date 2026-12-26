import { MAX_SESSION_EDIT_TIMES } from '@/lib/session-edit-times';
import * as server from '../../../convex/lib/requestLimits';
import { NAMES_QUERY_CHUNK_SIZE, SMALL_ROWS_NAMES_CHUNK_SIZE } from '@/lib/api/results-api';
import { MAX_SAVED_SESSION_DEVICE_LEN } from '@/lib/api/saved-sessions-api';
import { MAX_SAVED_SESSION_ATHLETE_NAMES } from '@/lib/saved-sessions-outbox';

const COPIED_BY_THE_APP: Partial<Record<keyof typeof server, number>> = { MAX_SAVED_SESSION_ATHLETE_NAMES, MAX_SAVED_SESSION_DEVICE_LEN, MAX_SAVED_SESSIONS_PER_USER: MAX_SESSION_EDIT_TIMES };

const SENT_IN_CHUNKS: Partial<Record<keyof typeof server, readonly number[]>> = {
  MAX_NAME_LIST_LEN: [NAMES_QUERY_CHUNK_SIZE, SMALL_ROWS_NAMES_CHUNK_SIZE],
};

const NOT_ENFORCED_BY_THE_APP: readonly (keyof typeof server)[] = [
  'MAX_SAVED_SESSION_ID_LEN',
  'MAX_SAVED_SESSION_MEET_LEN',
  'MAX_SAVED_SESSION_FIELD_LEN',
  'MAX_SAVED_SESSION_NOTES_LEN',
  'MAX_SAVED_SESSION_ATHLETE_NAME_LEN',
  'MAX_NAME_LEN',
  'FIRST_WRAPPED_YEAR',
  'LAST_WRAPPED_YEAR',
];

describe("the server's request limits", () => {
  it('are copied by the app unchanged', () => {
    expect(server).toMatchObject(COPIED_BY_THE_APP);
  });

  it('are never exceeded by a chunk of names', () => {
    for (const chunkSize of SENT_IN_CHUNKS.MAX_NAME_LIST_LEN ?? []) expect(chunkSize).toBeLessThanOrEqual(server.MAX_NAME_LIST_LEN);
  });

  it('are each compared here, or named as not enforced by the app', () => {
    expect([...Object.keys(COPIED_BY_THE_APP), ...Object.keys(SENT_IN_CHUNKS), ...NOT_ENFORCED_BY_THE_APP].sort()).toEqual(Object.keys(server).sort());
  });
});
