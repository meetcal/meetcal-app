import * as Effect from 'effect/Effect';

import { isMinorAgeGroup, type KnownAgeGroup } from '@/lib/age-group';
import { assertHasFields } from '@/lib/api/api-validators';
import { reading, requested, requireToken } from '@/lib/api/meetcal-api';

const PATH = '/users/me/age-group';

const minorGroupIn = (response: unknown) =>
  reading(() => {
    const { group } = assertHasFields(response, PATH, ['group']);
    if (group !== null && !isMinorAgeGroup(group)) throw new Error(`${PATH}.group expected an age group or null`);
    return group;
  });

export const accountAgeGroup = Effect.fnUntraced(function* (token: string | null) {
  const authToken = yield* reading(() => requireToken(token, 'accountAgeGroup'));
  return yield* minorGroupIn(yield* requested({ path: PATH, fn: 'ageGroups:mine', kind: 'query', token: authToken, args: {} }));
});

export const accountAgeGroupRecorded = Effect.fnUntraced(function* (token: string | null, group: KnownAgeGroup) {
  const authToken = yield* reading(() => requireToken(token, 'recordAccountAgeGroup'));
  return yield* minorGroupIn(yield* requested({ path: PATH, fn: 'ageGroups:record', kind: 'mutation', token: authToken, args: { group } }));
});
