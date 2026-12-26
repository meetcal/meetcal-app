import type * as Effect from 'effect/Effect';

import type * as savedSessionsApi from '@/lib/api/saved-sessions-api';
import { attempting } from '@/lib/effects';

type Api = typeof savedSessionsApi;
type Answer<Call extends (...asked: never[]) => Effect.Effect<unknown, unknown>> = Promise<Effect.Success<ReturnType<Call>>>;

export const mockFetchSavedSessions = jest.fn<Answer<Api['savedSessionRows']>, Parameters<Api['savedSessionRows']>>(async () => []);
export const mockPutSavedSession = jest.fn<Answer<Api['savedSessionPut']>, Parameters<Api['savedSessionPut']>>(async (_token, id) => ({
  session_id: id,
  updated_at: 1,
}));
export const mockDeleteSavedSession = jest.fn<Answer<Api['savedSessionDeleted']>, Parameters<Api['savedSessionDeleted']>>(async () => ({
  deleted: true,
}));
export const mockDeleteSavedSessions = jest.fn<Answer<Api['savedSessionsDeleted']>, Parameters<Api['savedSessionsDeleted']>>(async () => ({
  deleted_count: 0,
}));

export const mockedSavedSessionsApi = {
  savedSessionRows: (...asked: Parameters<Api['savedSessionRows']>) => attempting(() => mockFetchSavedSessions(...asked)),
  savedSessionPut: (...asked: Parameters<Api['savedSessionPut']>) => attempting(() => mockPutSavedSession(...asked)),
  savedSessionDeleted: (...asked: Parameters<Api['savedSessionDeleted']>) => attempting(() => mockDeleteSavedSession(...asked)),
  savedSessionsDeleted: (...asked: Parameters<Api['savedSessionsDeleted']>) => attempting(() => mockDeleteSavedSessions(...asked)),
};
