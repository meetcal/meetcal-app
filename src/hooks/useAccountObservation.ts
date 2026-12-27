import { useAtom } from '@effect/atom-react/Hooks';
import * as Effect from 'effect/Effect';
import { useEffect, useRef, useState } from 'react';

import { useNetworkConfirmationEpoch } from '@/hooks/useRetryOnReconnect';
import { authHintForDisplay, refreshAuthCacheForVerifiedUser, type AuthCacheData } from '@/lib/authCache';
import { viewAtom } from '@/lib/data/view-atom';
import { logged } from '@/lib/device-storage';
import { attempting, bugsReported, promised } from '@/lib/effects';
import { networkObserved } from '@/lib/networkUtils';

type Observation = {
  userId: string | null | undefined;
  hint: AuthCacheData | null;
  readOnly: boolean;
  online: boolean | null;
  epoch: number;
};

const UNCHECKED: Observation = { userId: undefined, hint: null, readOnly: false, online: null, epoch: -1 };

export function useAccountObservation(userId: string | null, loaded: boolean, purpose: 'guard' | 'storage') {
  const [observation] = useState(() => viewAtom(UNCHECKED));
  const [answer, setAnswer] = useAtom(observation);
  const prior = useRef<AuthCacheData | null>(null);
  const current = answer.userId === userId ? answer : null;
  const needsAccount = purpose === 'guard' || !userId;
  const observed = current?.online ?? null;
  const epoch = useNetworkConfirmationEpoch(needsAccount && loaded && observed !== true, observed);

  useEffect(() => {
    if (userId) prior.current = null;
    if (!needsAccount) {
      setAnswer(UNCHECKED);
      return;
    }
    let active = true;
    const check = Effect.gen(function* () {
      const connection = yield* Effect.cached(loaded || purpose === 'guard' ? networkObserved : Effect.succeed(null));
      if (loaded && purpose === 'guard') {
        yield* attempting(() => refreshAuthCacheForVerifiedUser(userId, () => promised(connection), () => active)).pipe(
          Effect.catch(logged('Error refreshing the cached sign-in:')),
          Effect.forkDetach({ startImmediately: true }),
        );
      }
      const [cache, online] = yield* Effect.all([authHintForDisplay(prior.current), connection], { concurrency: 2 });
      if (!active) return;
      prior.current = !userId && !(loaded && online) ? cache.hint : null;
      setAnswer({ userId, hint: prior.current, readOnly: cache.readOnly, online, epoch });
    });
    const fiber = Effect.runFork(check.pipe(bugsReported('Error checking the cached sign-in:')));
    return () => {
      active = false;
      fiber.interruptUnsafe();
    };
  }, [userId, loaded, needsAccount, purpose, epoch, setAnswer]);

  return {
    resolved: !needsAccount || current !== null,
    hint: current?.hint ?? null,
    readOnly: current?.readOnly ?? false,
    online: current?.epoch === epoch ? observed : null,
  };
}
