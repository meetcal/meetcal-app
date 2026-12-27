import type * as Effect from 'effect/Effect';

import type * as preferencesApi from '@/lib/api/user-preferences-api';
import { attempting } from '@/lib/effects';

type Api = typeof preferencesApi;
type Answer = Promise<Effect.Success<ReturnType<Api['userPreferences']>>>;

export const mockFetchUserPreferences = jest.fn<Answer, Parameters<Api['userPreferences']>>(async () => ({ auto_unsave_started_sessions: false }));
export const mockPatchAutoUnsave = jest.fn<Answer, Parameters<Api['autoUnsaveChanged']>>(async (_token, enabled) => ({ auto_unsave_started_sessions: enabled }));

export const mockedUserPreferencesApi = {
  userPreferences: (...asked: Parameters<Api['userPreferences']>) => attempting(() => mockFetchUserPreferences(...asked)),
  autoUnsaveChanged: (...asked: Parameters<Api['autoUnsaveChanged']>) => attempting(() => mockPatchAutoUnsave(...asked)),
};
