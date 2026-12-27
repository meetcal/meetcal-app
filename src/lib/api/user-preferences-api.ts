import * as Effect from 'effect/Effect';

import { assertHasFields } from '@/lib/api/api-validators';
import { reading, requested, requireToken } from '@/lib/api/meetcal-api';
import type { ApiCall } from '@/lib/api/transport';

type UserPreferences = { auto_unsave_started_sessions: boolean };

const PREFERENCES_PATH = '/users/me/preferences';

function readPreferences(response: unknown, path: string): UserPreferences {
  const row = assertHasFields(response, path, ['auto_unsave_started_sessions']);
  if (typeof row.auto_unsave_started_sessions !== 'boolean') {
    throw new Error(`${path}.auto_unsave_started_sessions expected a boolean`);
  }
  return { auto_unsave_started_sessions: row.auto_unsave_started_sessions };
}

const preferencesAnswered = Effect.fnUntraced(function* (label: string, token: string, call: Omit<ApiCall, 'token'>) {
  const authToken = yield* reading(() => requireToken(token, label));
  const response = yield* requested({ ...call, token: authToken });
  return yield* reading(() => readPreferences(response, call.path));
});

export const userPreferences = (token: string) =>
  preferencesAnswered('fetchUserPreferences', token, { path: PREFERENCES_PATH, fn: 'users:preferences', kind: 'query', args: {} });

export const autoUnsaveChanged = (token: string, enabled: boolean) =>
  preferencesAnswered('patchAutoUnsavePreference', token, {
    path: `${PREFERENCES_PATH}/auto-unsave`,
    fn: 'users:setAutoUnsave',
    kind: 'mutation',
    args: { enabled },
  });
