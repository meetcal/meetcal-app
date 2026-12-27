import * as Effect from 'effect/Effect';

import { logged } from '@/lib/device-storage';
import { bugsAsFailures } from '@/lib/effects';
import { networkAvailable } from '@/lib/networkUtils';
import { meetByName } from '@/lib/api/meets-api';
import { cachedMeetNamed } from './meets-list-cache';
import { devLog } from '@/lib/logger';

export const knownMeet = Effect.fnUntraced(
  function* (name: string) {
    const cached = yield* cachedMeetNamed(name);
    if (cached) return cached;
    if (!(yield* networkAvailable)) return null;
    const found = yield* meetByName(name);
    if (!found) devLog('No meet found with name:', name);
    return found;
  },
  (work, name) =>
    work.pipe(
      bugsAsFailures,
      Effect.tapError(logged('Error in knownMeet:')),
      Effect.catch(() => cachedMeetNamed(name)),
    ),
);
