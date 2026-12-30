import * as Effect from 'effect/Effect';
import { Platform } from 'react-native';
import {
  AppStore,
  detectStore,
  getAppleDeclaredAgeRangeStatus,
  getGooglePlayAgeRangeStatus,
  isEligibleForAppleAgeRange,
  isGooglePlayAgeSharingMandatory,
  PlayAgeSignalsAccessStatus,
  setAgeRangeThresholds,
} from 'react-native-play-age-range-declaration';

import { AGE_LIMITS, ageGroupOf } from '@/lib/age-group';
import { attempting } from '@/lib/effects';

const REFUSED_BY_APPLE = 'notAvailable';

const appleAgeGroup = Effect.gen(function* () {
  yield* Effect.sync(() => setAgeRangeThresholds([...AGE_LIMITS]));
  const { status, error, lowerBound, upperBound } = yield* attempting(getAppleDeclaredAgeRangeStatus);
  if (status === 'declined' || error === REFUSED_BY_APPLE) return null;
  if (error !== undefined) return yield* Effect.fail(new Error(`Apple gave no age range: ${error}`));
  return ageGroupOf({ from: lowerBound, to: upperBound });
});

const googleAgeGroup = Effect.gen(function* () {
  const { accessStatus, error, ageLower, ageUpper } = (yield* attempting(getGooglePlayAgeRangeStatus)).raw;
  if (accessStatus === PlayAgeSignalsAccessStatus.NOT_SHARED) return null;
  if (error !== undefined || accessStatus !== PlayAgeSignalsAccessStatus.SHARED) {
    return yield* Effect.fail(new Error(`Google Play gave no age range: ${error ?? 'the age is not verified yet'}`));
  }
  return ageGroupOf({ from: ageLower, to: ageUpper });
});

const mustAskGoogle = Effect.suspend(() =>
  detectStore() === AppStore.GOOGLE_PLAY ? attempting(isGooglePlayAgeSharingMandatory) : Effect.succeed(false),
);

export const ageMustBeAsked = Effect.suspend(() => (Platform.OS === 'ios' ? attempting(isEligibleForAppleAgeRange) : mustAskGoogle));

export const ageAsked = Effect.suspend(() => (Platform.OS === 'ios' ? appleAgeGroup : googleAgeGroup));
