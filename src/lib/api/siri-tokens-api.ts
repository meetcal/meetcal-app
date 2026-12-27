import * as Effect from 'effect/Effect';

import { assertHasFields } from '@/lib/api/api-validators';
import { reading, requested, requireToken } from '@/lib/api/meetcal-api';

export type IssuedApiToken = { token: string; tokenId: string; expiresAt: number };

export const siriTokenIssued = Effect.fnUntraced(function* (token: string) {
  const authToken = yield* reading(() => requireToken(token, 'issueSiriToken'));
  const path = '/api-tokens';
  const response = yield* requested({ path, fn: 'apiTokens:issue', kind: 'action', token: authToken, args: { client: 'siri' } });
  return yield* reading((): IssuedApiToken => {
    const row = assertHasFields(response, path, ['token', 'tokenId', 'expiresAt']);
    if (typeof row.token !== 'string' || row.token.length === 0) throw new Error('/api-tokens.token expected a non-empty string');
    if (typeof row.tokenId !== 'string' || row.tokenId.length === 0) throw new Error('/api-tokens.tokenId expected a non-empty string');
    if (typeof row.expiresAt !== 'number' || !Number.isFinite(row.expiresAt)) throw new Error('/api-tokens.expiresAt expected a number');
    return { token: row.token, tokenId: row.tokenId, expiresAt: row.expiresAt };
  });
});

export const apiTokenRevoked = Effect.fnUntraced(function* (token: string) {
  const authToken = yield* reading(() => requireToken(token, 'revokeApiToken'));
  yield* requested({ path: '/api-tokens/revoke', fn: 'apiTokens:revoke', kind: 'mutation', token: authToken, args: {} });
});
