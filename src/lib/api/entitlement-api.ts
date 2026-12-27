import * as Effect from 'effect/Effect';

import { assertHasFields } from '@/lib/api/api-validators';
import { reading, requested, requireToken } from '@/lib/api/meetcal-api';
import { ENTITLEMENT_CHECK_TIMEOUT_MS, type AccessPass } from '@/lib/api/premium-queries';

export const serverEntitlementRefreshed = Effect.fnUntraced(function* (token: string) {
  const authToken = yield* reading(() => requireToken(token, 'refreshServerEntitlement'));
  const path = '/users/me/entitlement';
  const response = yield* requested({ path, fn: 'entitlements:refresh', kind: 'action', token: authToken, args: {} }, ENTITLEMENT_CHECK_TIMEOUT_MS);
  return yield* reading(() => {
    const row = assertHasFields(response, path, ['active']);
    if (typeof row.active !== 'boolean') throw new Error('/users/me/entitlement.active expected a boolean');
    return { active: row.active };
  });
});

export const subscriberPass = Effect.fnUntraced(function* (token: string) {
  const authToken = yield* reading(() => requireToken(token, 'fetchAccessPass'));
  const path = '/access-pass';
  const response = yield* requested({ path, fn: 'accessPass:pass', kind: 'query', token: authToken, args: {} });
  return yield* reading((): AccessPass => {
    const row = assertHasFields(response, path, ['pass', 'rotatesAt']);
    if (typeof row.pass !== 'string' || row.pass.length === 0) throw new Error('/access-pass.pass expected a non-empty string');
    if (typeof row.rotatesAt !== 'number' || !Number.isFinite(row.rotatesAt)) throw new Error('/access-pass.rotatesAt expected a number');
    return { pass: row.pass, rotatesAt: row.rotatesAt };
  });
});
