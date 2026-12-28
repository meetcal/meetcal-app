import * as Effect from 'effect/Effect';

import { reading, requested, requireToken } from '@/lib/api/meetcal-api';

export const policyAcceptanceRecorded = Effect.fnUntraced(function* (token: string | null, acceptedAt: number) {
  const authToken = yield* reading(() => requireToken(token, 'recordPolicyAcceptance'));
  yield* requested({ path: '/users/me/policy-acceptances', fn: 'policyAcceptances:record', kind: 'mutation', token: authToken, args: { acceptedAt } });
});
