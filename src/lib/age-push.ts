import * as Effect from 'effect/Effect';
import { OneSignal } from 'react-native-onesignal';

import { logged, removeStored, storedText, storeText } from '@/lib/device-storage';
import { bugsAsFailures } from '@/lib/effects';
import { accountAgeAwaited, deviceAgeAwaited, isKnownUnder13 } from '@/lib/known-age';

export const PUSH_OFF_FOR_AGE_KEY = '@push_off_for_age';

const pushStopped = Effect.suspend(() => {
  OneSignal.InAppMessages.setPaused(true);
  OneSignal.User.pushSubscription.optOut();
  return storeText(PUSH_OFF_FOR_AGE_KEY, 'true');
});

const pushRestored = Effect.gen(function* () {
  if ((yield* storedText(PUSH_OFF_FOR_AGE_KEY)) !== 'true') return;
  OneSignal.InAppMessages.setPaused(false);
  OneSignal.User.pushSubscription.optIn();
  yield* removeStored(PUSH_OFF_FOR_AGE_KEY);
});

export const pushFollowsAge = Effect.fnUntraced(function* (userId: string | null) {
  yield* deviceAgeAwaited;
  if (!isKnownUnder13() && userId !== null) yield* accountAgeAwaited(userId);
  yield* isKnownUnder13() ? pushStopped : pushRestored;
}, bugsAsFailures, Effect.catch(logged('[age] could not change push notifications', 'warn')));
