import * as Effect from 'effect/Effect';

import { Meet } from '@/data/types/meet';
import { logged } from '@/lib/device-storage';
import { bugsAsFailures, promised } from '@/lib/effects';
import { isNetworkAvailable } from '@/lib/networkUtils';
import { meetByName } from '@/lib/api/meets-api';
import { cachedMeetNamed } from './meets-list-cache';
import { devLog } from '@/lib/logger';

const knownMeet = Effect.fnUntraced(
  function* (name: string) {
    const cached = yield* cachedMeetNamed(name);
    if (cached) return cached;
    if (!(yield* Effect.promise(isNetworkAvailable))) return null;
    const found = yield* meetByName(name);
    if (!found) devLog('No meet found with name:', name);
    return found;
  },
  (work, name) =>
    work.pipe(
      bugsAsFailures,
      Effect.tapError(logged('Error in fetchMeetByName:')),
      Effect.catch(() => cachedMeetNamed(name)),
    ),
);

export function fetchMeetByName(name: string): Promise<Meet | null> {
  return promised(knownMeet(name));
}
