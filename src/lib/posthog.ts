import PostHog from 'posthog-react-native';
import Constants from 'expo-constants';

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

const posthog = new PostHog(POSTHOG_API_KEY, {
  host: POSTHOG_HOST,
  disabled: !isPostHogConfigured,
  before_send: withoutLinkQueries,
});

if (isPostHogConfigured) {
  posthog
    .ready()
    .then(() => {
      posthog.capture('$app_version', {
        version: Constants.expoConfig?.version || 'unknown',
      });
    })
    .catch((error: unknown) => {
      if (__DEV__) console.warn('[posthog] client failed to initialise', error);
    });
}

export { posthog };
