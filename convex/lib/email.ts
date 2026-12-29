import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';

import { attempting, thrownError } from './effects';
import { isRecord } from './json';

export const EMAIL_RETRY_DELAYS_MS = [60_000, 5 * 60_000, 30 * 60_000] as const;

export function oneSignalCredentials(): { appId: string; authorization: string } {
  const appId = process.env.ONESIGNAL_APP_ID;
  const key = process.env.ONESIGNAL_REST_API_KEY;
  if (!appId || !key) throw new Error('ONESIGNAL_APP_ID and ONESIGNAL_REST_API_KEY must be set to reach OneSignal');
  return { appId, authorization: key.startsWith('os_') ? `Key ${key}` : `Basic ${key}` };
}

export async function sendEmail(to: string, subject: string, html: string, options: { replyTo?: string } = {}): Promise<string> {
  const { appId, authorization } = oneSignalCredentials();
  const response = await fetch('https://api.onesignal.com/notifications?c=email', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: authorization,
    },
    body: JSON.stringify({
      app_id: appId,
      target_channel: 'email',
      include_email_tokens: [to],
      email_subject: subject,
      email_body: html,
      ...(options.replyTo ? { email_reply_to_address: options.replyTo } : {}),
    }),
    signal: AbortSignal.timeout(30_000),
  });
  const body: unknown = await response.json().catch(() => ({}));
  const id = isRecord(body) && typeof body.id === 'string' ? body.id : '';
  if (!response.ok || id === '') throw new Error(`OneSignal email failed (${response.status}): ${JSON.stringify(isRecord(body) ? (body.errors ?? body) : body)}`);
  return id;
}

type EmailAttempt = { of: string; attempt: number; send: () => Promise<unknown>; retryAfter: (delayMs: number) => Promise<unknown> };

export const sentOrRescheduled = Effect.fnUntraced(function* ({ of, attempt, send, retryAfter }: EmailAttempt) {
  const sent = yield* Effect.result(attempting(send));
  if (Result.isSuccess(sent)) return true;
  const delay = EMAIL_RETRY_DELAYS_MS[attempt];
  if (delay === undefined) return yield* Effect.fail(sent.failure);
  console.warn(`${of}: email failed (attempt ${attempt + 1}), retrying in ${delay / 1000}s:`, thrownError(sent.failure));
  yield* attempting(() => retryAfter(delay));
  return false;
});
