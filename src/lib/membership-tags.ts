import * as Effect from 'effect/Effect';
import { OneSignal } from 'react-native-onesignal';
import Purchases from 'react-native-purchases';

import { logged } from '@/lib/device-storage';
import { attempting, bugsAsFailures } from '@/lib/effects';
import { isSubscribedPlan, type StorePlan } from '@/lib/subscription-status';

export const membershipTagged = (plan: StorePlan) =>
  Effect.all([attempting(() => OneSignal.User.getExternalId()), attempting(() => Purchases.getAppUserID())], { concurrency: 2 }).pipe(
    Effect.map(([oneSignalExternalId, revenueCatAppUserId]) => {
      if (!oneSignalExternalId || oneSignalExternalId !== revenueCatAppUserId) return;
      OneSignal.User.addTags({
        is_paid_member: isSubscribedPlan(plan) ? 'true' : 'false',
        membership_type: plan,
      });
    }),
    bugsAsFailures,
    Effect.catch(logged('Failed to sync OneSignal membership tags:', 'warn')),
  );
