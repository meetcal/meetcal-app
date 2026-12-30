import * as Effect from 'effect/Effect';
import { OneSignal } from 'react-native-onesignal';

import { logged, removeStored, storedText, storeText } from '@/lib/device-storage';
import { bugsAsFailures } from '@/lib/effects';
import { deviceAgeAwaited, deviceAgeGroup } from '@/lib/known-age';

export const PUSH_OFF_FOR_AGE_KEY = '@push_off_for_age';

export const pushFollowsAge = deviceAgeAwaited.pipe(
  Effect.andThen(
    Effect.gen(function* () {
      if (deviceAgeGroup() === 'under13') {
        OneSignal.InAppMessages.setPaused(true);
        OneSignal.User.pushSubscription.optOut();
        yield* storeText(PUSH_OFF_FOR_AGE_KEY, 'true');
        return;
      }
      if ((yield* storedText(PUSH_OFF_FOR_AGE_KEY)) !== 'true') return;
      OneSignal.InAppMessages.setPaused(false);
      OneSignal.User.pushSubscription.optIn();
      yield* removeStored(PUSH_OFF_FOR_AGE_KEY);
    }),
  ),
  bugsAsFailures,
  Effect.catch(logged('[age] could not change push notifications', 'warn')),
);
