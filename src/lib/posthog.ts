import * as Effect from 'effect/Effect';
import PostHog from 'posthog-react-native';
import Constants from 'expo-constants';

import { attempting, bugsAsFailures, thrownError } from '@/lib/effects';
import { canShareAnalytics, deviceAgeAwaited } from '@/lib/known-age';
import { devWarn } from '@/lib/logger';

const POSTHOG_API_KEY = process.env.EXPO_PUBLIC_POSTHOG_API_KEY ?? '';
const POSTHOG_HOST =
  process.env.EXPO_PUBLIC_POSTHOG_HOST || 'https://app.posthog.com';
const isPostHogConfigured = POSTHOG_API_KEY.length > 0;

type CapturedEvent = { properties?: Record<string, unknown> };

function withoutLinkQueries<Event extends CapturedEvent>(event: Event | null): Event | null {
  if (!event?.properties) return event;
  const properties = Object.fromEntries(
    Object.entries(event.properties).map(([key, value]) => [
      key,
      typeof value === 'string' && value.includes('://') ? value.replace(/[?#].*$/s, '') : value,
    ]),
  );
  return { ...event, properties };
}

const nothingSent = Effect.sync(() => new Response('{}', { status: 200 }));

class OptOutPostHog extends PostHog {
  override fetch(...request: Parameters<PostHog['fetch']>): ReturnType<PostHog['fetch']> {
    const sent = attempting(() => super.fetch(...request)).pipe(Effect.mapError(thrownError));
    return Effect.runPromise(
      deviceAgeAwaited.pipe(Effect.andThen(Effect.suspend(() => (this.optedOut || !canShareAnalytics() ? nothingSent : sent)))),
    );
  }
}

const posthog = new OptOutPostHog(POSTHOG_API_KEY, {
  host: POSTHOG_HOST,
  disabled: !isPostHogConfigured,
  before_send: (event) => (canShareAnalytics() ? withoutLinkQueries(event) : null),
});

export const capturedOnceReady = (...event: Parameters<typeof posthog.capture>) =>
  attempting(() => posthog.ready()).pipe(
    Effect.andThen(Effect.sync(() => posthog.capture(...event))),
    bugsAsFailures,
  );

export const analyticsShared = attempting(() => posthog.ready()).pipe(Effect.map(() => !posthog.optedOut));

export const analyticsSharingChanged = (shared: boolean) =>
  attempting(() => (shared ? posthog.optIn() : posthog.optOut())).pipe(Effect.andThen(analyticsShared));

if (isPostHogConfigured) {
  Effect.runFork(
    capturedOnceReady('$app_version', { version: Constants.expoConfig?.version || 'unknown' }).pipe(
      Effect.catch((failure) => Effect.sync(() => devWarn('[posthog] client failed to initialise', thrownError(failure)))),
    ),
  );
}

export { posthog };
