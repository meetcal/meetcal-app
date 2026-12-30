import * as Effect from 'effect/Effect';
import { OneSignal } from 'react-native-onesignal';

import { logged } from '@/lib/device-storage';
import { attempting } from '@/lib/effects';
import { deviceAgeAwaited, deviceAgeGroup } from '@/lib/known-age';
import { onboardingComplete } from '@/lib/onboarding';

export const PUSH_PERMISSION_PROMPT_DELAY_MS = 8000;

export const pushPermissionAskedAfterFirstPaint = Effect.gen(function* () {
  const [wasOnboardedAtLaunch] = yield* Effect.all([onboardingComplete, Effect.sleep(PUSH_PERMISSION_PROMPT_DELAY_MS), deviceAgeAwaited], {
    concurrency: 'unbounded',
  });
  if (wasOnboardedAtLaunch && deviceAgeGroup() !== 'under13') yield* attempting(() => OneSignal.Notifications.requestPermission(false));
}).pipe(Effect.catch(logged('OneSignal permission request failed:', 'warn')));
