import { oneSignalCredentials } from './email';
import { isRecord } from './json';

const ONE_SIGNAL_TIMEOUT_MS = 10_000;

const sameEmail = (stored: string, wanted: string) => stored.trim().toLowerCase() === wanted.trim().toLowerCase();

type EmailSubscription = { id: unknown; token: string; enabled: unknown };

function emailSubscription(held: unknown): EmailSubscription[] {
  return isRecord(held) && held.type === 'Email' && typeof held.token === 'string' ? [{ id: held.id, token: held.token, enabled: held.enabled }] : [];
}

async function emailSubscriptions(userId: string): Promise<EmailSubscription[]> {
  const { appId, authorization } = oneSignalCredentials();
  const response = await fetch(`https://api.onesignal.com/apps/${appId}/users/by/external_id/${encodeURIComponent(userId)}`, {
    headers: { Authorization: authorization },
    signal: AbortSignal.timeout(ONE_SIGNAL_TIMEOUT_MS),
  });
  if (response.status === 404) return [];
  if (!response.ok) throw new Error(`OneSignal user lookup failed (${response.status})`);
  const user: unknown = await response.json();
  if (!isRecord(user) || !Array.isArray(user.subscriptions)) throw new Error('OneSignal answered a user without subscriptions');
  return user.subscriptions.flatMap(emailSubscription);
}

export async function holdsEmail(userId: string, email: string): Promise<boolean> {
  return (await emailSubscriptions(userId)).some(({ token }) => sameEmail(token, email));
}

export async function unsubscribeEmails(userId: string): Promise<void> {
  const { appId, authorization } = oneSignalCredentials();
  const failures: unknown[] = [];
  for (const { id, token, enabled } of await emailSubscriptions(userId)) {
    if (enabled === false) continue;
    try {
      if (typeof id !== 'string' || !id.trim()) throw new Error('OneSignal answered an email subscription without an id');
      const response = await fetch(`https://api.onesignal.com/apps/${appId}/subscriptions/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: authorization },
        body: JSON.stringify({ subscription: { type: 'Email', token, enabled: false } }),
        signal: AbortSignal.timeout(ONE_SIGNAL_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`OneSignal unsubscribe failed (${response.status})`);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length) throw failures[0];
}
