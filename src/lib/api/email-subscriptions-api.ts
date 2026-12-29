import * as Effect from 'effect/Effect';

import { assertHasFields } from '@/lib/api/api-validators';
import { reading, requested, requireToken } from '@/lib/api/meetcal-api';

const PATH = '/users/me/email-subscription';

export const emailKnown = Effect.fnUntraced(function* (token: string | null, email: string) {
  const authToken = yield* reading(() => requireToken(token, 'emailKnown'));
  const response = yield* requested({ path: PATH, fn: 'emailSubscriptions:known', kind: 'action', token: authToken, args: { email } });
  return yield* reading(() => {
    const { known } = assertHasFields(response, PATH, ['known']);
    if (typeof known !== 'boolean') throw new Error(`${PATH}.known expected a boolean`);
    return known;
  });
});
