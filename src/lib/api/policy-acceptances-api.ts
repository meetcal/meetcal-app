import * as Effect from 'effect/Effect';

import { assertHasFields } from '@/lib/api/api-validators';
import { reading, requested, requireToken } from '@/lib/api/meetcal-api';

const PATH = '/users/me/policy-acceptances';

export const policyAcceptanceRecorded = Effect.fnUntraced(function* (token: string | null, acceptedAt: number) {
  const authToken = yield* reading(() => requireToken(token, 'recordPolicyAcceptance'));
  yield* requested({ path: PATH, fn: 'policyAcceptances:record', kind: 'mutation', token: authToken, args: { acceptedAt } });
});

export const policyAcceptanceDue = Effect.fnUntraced(function* (token: string | null, accountCreatedAt: number) {
  const authToken = yield* reading(() => requireToken(token, 'policyAcceptanceDue'));
  const response = yield* requested({ path: PATH, fn: 'policyAcceptances:isDue', kind: 'query', token: authToken, args: { accountCreatedAt } });
  return yield* reading(() => {
    const { due } = assertHasFields(response, PATH, ['due']);
    if (typeof due !== 'boolean') throw new Error(`${PATH}.due expected a boolean`);
    return due;
  });
});
