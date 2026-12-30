import { useAtom } from '@effect/atom-react/Hooks';
import * as Effect from 'effect/Effect';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { useNetworkConfirmationEpoch } from '@/hooks/useRetryOnReconnect';
import { useIsUnder13 } from '@/hooks/useKnownAge';
import { authHintForDisplay, authSignedOut, displayedAuthHint, latestAuthHint, signOutRetried, verifiedAuthCached, type AuthCacheData } from '@/lib/authCache';
import { hintRemainingMs, signedInHintId } from '@/lib/auth-hint';
import { viewAtom } from '@/lib/data/view-atom';
import { bugsReported } from '@/lib/effects';
import { networkObserved, stillOffline } from '@/lib/networkUtils';
import { resolveStorageUserId } from '@/lib/saved-sessions-user';

type Observation = {
  userId: string | null | undefined;
  loaded: boolean;
  hint: AuthCacheData | null;
  readOnly: boolean;
  online: boolean | null;
  epoch: number;
};

const UNCHECKED: Observation = { userId: undefined, loaded: false, hint: null, readOnly: false, online: null, epoch: -1 };
const subscribe = (changed: () => void) => authSignedOut.subscribe(changed);
const hasSignedOut = () => authSignedOut.value;

function useHintExpiry(answer: Observation, update: (f: (prior: Observation) => Observation) => void) {
  useEffect(() => {
    const hint = answer.hint;
    if (!hint) return;
    const expiry = Effect.runFork(Effect.gen(function* () {
      let remaining = hintRemainingMs(hint.timestamp);
      while (remaining > 0) {
        yield* Effect.sleep(remaining);
        remaining = hintRemainingMs(hint.timestamp);
      }
      update((current) => current.hint === hint ? { ...current, hint: null } : current);
    }));
    return () => expiry.interruptUnsafe();
  }, [answer.hint, update]);
}

export function useAccountObservation(userId: string | null, loaded: boolean, purpose: 'guard' | 'storage' | 'hint' | 'age', enabled = true) {
  const [observation] = useState(() => viewAtom(UNCHECKED));
  const [answer, setAnswer] = useAtom(observation);
  useHintExpiry(answer, setAnswer);
  const cleared = useSyncExternalStore(subscribe, hasSignedOut);
  const under13 = useIsUnder13();
  const signedOut = !userId && (cleared || (purpose !== 'age' && under13));
  const prior = useRef<AuthCacheData | null>(null);
  const current = enabled && !signedOut && answer.userId === userId ? answer : null;
  const needsAccount = enabled && !signedOut && (purpose === 'guard' || !userId);
  const observed = current?.loaded === loaded ? current.online : null;
  const waiting = loaded ? observed !== true : current?.readOnly === true;
  const epoch = useNetworkConfirmationEpoch(needsAccount && waiting, observed);

  const watchingHint = needsAccount && !userId && current !== null && !(loaded && observed);
  useEffect(() => {
    if (!watchingHint) return;
    const accept = (read: typeof latestAuthHint.value) => {
      if (read === undefined) return;
      const view = displayedAuthHint(read, prior.current);
      prior.current = view.hint;
      setAnswer((previous) => previous.userId === null && !(previous.loaded && previous.online)
        ? { ...previous, ...view }
        : previous);
    };
    const stop = latestAuthHint.subscribe(accept);
    accept(latestAuthHint.value);
    return stop;
  }, [watchingHint, setAnswer]);

  useEffect(() => {
    if (userId || !needsAccount) prior.current = null;
    if (!needsAccount) {
      setAnswer(UNCHECKED);
      if (signedOut && purpose === 'guard') Effect.runFork(signOutRetried);
      return;
    }
    let active = true;
    const check = Effect.gen(function* () {
      const connection = yield* Effect.cached(loaded || purpose === 'guard' ? networkObserved : Effect.succeed(null));
      if (loaded) {
        yield* verifiedAuthCached(userId, connection, () => active).pipe(
          bugsReported('Error refreshing the cached sign-in:'),
          Effect.forkDetach({ startImmediately: true }),
        );
      }
      const read = userId ? Effect.succeed({ hint: null, readOnly: false }) : authHintForDisplay(prior.current);
      const [cache, online] = yield* Effect.all([read, connection], { concurrency: 2 });
      if (!active) return;
      const latest = latestAuthHint.value;
      const view = userId || latest === undefined ? cache : displayedAuthHint(latest, cache.hint);
      prior.current = !userId && !(loaded && online) ? view.hint : null;
      setAnswer({ userId, loaded, hint: prior.current, readOnly: view.readOnly, online, epoch });
    });
    const fiber = Effect.runFork(check.pipe(bugsReported('Error checking the cached sign-in:')));
    return () => {
      active = false;
      fiber.interruptUnsafe();
    };
  }, [userId, loaded, needsAccount, purpose, epoch, setAnswer, signedOut]);

  const hint = current?.hint && hintRemainingMs(current.hint.timestamp) ? current.hint : null;
  const online = current?.epoch === epoch ? observed : null;
  const ownerId = resolveStorageUserId({
    clerkUserId: userId,
    isClerkLoaded: loaded,
    hasNetwork: online === true,
    cachedUserId: signedInHintId(hint),
  });
  const stillValid = useCallback(() => {
    if (userId) return true;
    if (loaded && !stillOffline()) return false;
    const latest = latestAuthHint.value;
    return Boolean(hint?.isSignedIn && !hasSignedOut() && hintRemainingMs(hint.timestamp) &&
      (latest === undefined || (latest !== 'unavailable' && latest?.isSignedIn && latest.userId === hint.userId)));
  }, [userId, loaded, hint]);
  return {
    resolved: !needsAccount || current !== null,
    hint,
    ownerId,
    signedOut,
    stillValid,
    readOnly: current?.readOnly ?? false,
    online,
  };
}

export function useCachedSignIn(enabled = true) {
  const { resolved, hint, signedOut, readOnly } = useAccountObservation(null, false, 'hint', enabled);
  return { resolved, hint: readOnly ? null : hint, signedOut, readOnly };
}
