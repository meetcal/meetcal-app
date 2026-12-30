import * as Effect from 'effect/Effect';
import { OneSignal } from 'react-native-onesignal';

import { logged, removeStored, storedText, storeText } from '@/lib/device-storage';
import { attempting, bugsAsFailures } from '@/lib/effects';
import { accountAgeAwaited, deviceAgeAwaited, isKnownUnder13 } from '@/lib/known-age';

export const PUSH_OFF_FOR_AGE_KEY = '@push_off_for_age';

const pushStopped = Effect.gen(function* () {
  OneSignal.InAppMessages.setPaused(true);
  const wasEnabled = yield* attempting(() => OneSignal.User.pushSubscription.getOptedInAsync()).pipe(
    Effect.catch(() => Effect.succeed(false)),
  );
  OneSignal.User.pushSubscription.optOut();
  if (wasEnabled) yield* storeText(PUSH_OFF_FOR_AGE_KEY, 'true');
  else if ((yield* storedText(PUSH_OFF_FOR_AGE_KEY)) === null) yield* storeText(PUSH_OFF_FOR_AGE_KEY, 'false');
});

const pushRestored = Effect.gen(function* () {
  const wasEnabled = yield* storedText(PUSH_OFF_FOR_AGE_KEY);
  if (wasEnabled === null) return;
  OneSignal.InAppMessages.setPaused(false);
  if (wasEnabled === 'true') OneSignal.User.pushSubscription.optIn();
  yield* removeStored(PUSH_OFF_FOR_AGE_KEY);
});

export const pushFollowsAge = Effect.fnUntraced(function* (userId: string | null) {
  yield* deviceAgeAwaited;
  if (!isKnownUnder13() && userId !== null) yield* accountAgeAwaited(userId);
  yield* isKnownUnder13() ? pushStopped : pushRestored;
}, bugsAsFailures, Effect.catch(logged('[age] could not change push notifications', 'warn')));
