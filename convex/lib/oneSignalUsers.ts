import { oneSignalCredentials } from './email';
import { isRecord } from './json';

const ONE_SIGNAL_TIMEOUT_MS = 10_000;

const sameEmail = (stored: string, wanted: string) => stored.trim().toLowerCase() === wanted.trim().toLowerCase();

export async function holdsEmail(userId: string, email: string): Promise<boolean> {
  const { appId, authorization } = oneSignalCredentials();
  const response = await fetch(`https://api.onesignal.com/apps/${appId}/users/by/external_id/${encodeURIComponent(userId)}`, {
    headers: { Authorization: authorization },
    signal: AbortSignal.timeout(ONE_SIGNAL_TIMEOUT_MS),
  });
  if (response.status === 404) return false;
  if (!response.ok) throw new Error(`OneSignal user lookup failed (${response.status})`);
  const user: unknown = await response.json();
  if (!isRecord(user) || !Array.isArray(user.subscriptions)) throw new Error('OneSignal answered a user without subscriptions');
  return user.subscriptions.some((held: unknown) => isRecord(held) && held.type === 'Email' && typeof held.token === 'string' && sameEmail(held.token, email));
}
