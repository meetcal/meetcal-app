import * as Effect from 'effect/Effect';

import { isRecord } from '../../lib/json';
import { botChallengeOf } from './botChallenge';
import { HttpStatusError, requestError, type RequestError } from './http';
import { SourceUnreadable } from './sourceError';

export const UNBLOCK_URL = 'https://production-sfo.browserless.io/unblock';

export class BrowserlessQuotaError extends HttpStatusError {
  constructor(
    status: number,
    readonly detail: string,
  ) {
    super(UNBLOCK_URL, status);
    this.name = 'BrowserlessQuotaError';
    this.message = `Browserless refused for the plan (${status}): ${detail}`;
  }
}

export class BrowserlessKeyError extends HttpStatusError {
  constructor(
    status: number,
    readonly detail: string,
  ) {
    super(UNBLOCK_URL, status);
    this.name = 'BrowserlessKeyError';
    this.message = `Browserless refused the token (${status}): ${detail}`;
  }
}

const QUOTA_TEXT = /quota|units?\b|usage|limit|exceed|payment|billing|plan\b|subscription|credit|upgrade/i;

export function isQuotaRefusal(status: number, body: string): boolean {
  if (status === 402 || status === 429) return true;
  return (status === 401 || status === 403) && QUOTA_TEXT.test(body);
}

export class ChallengeError extends Error {
  constructor(readonly url: string) {
    super(`${url} still showed the bot challenge`);
    this.name = 'ChallengeError';
  }
}

const refusal = (status: number, text: string): HttpStatusError => {
  const detail = text.replace(/\s+/g, ' ').trim().slice(0, 200);
  if (isQuotaRefusal(status, detail)) return new BrowserlessQuotaError(status, detail);
  if (status === 401 || status === 403) return new BrowserlessKeyError(status, detail);
  return new HttpStatusError(UNBLOCK_URL, status);
};

export const unblockedHtml = (url: string, token: string, timeoutMs: number): Effect.Effect<string, RequestError | ChallengeError | SourceUnreadable> =>
  Effect.gen(function* () {
    if (!token) return yield* new SourceUnreadable({ message: 'unblockedHtml: empty Browserless token' });
    const response = yield* Effect.tryPromise({
      try: (interrupted) =>
        fetch(UNBLOCK_URL, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ url, content: true, cookies: false, screenshot: false, browserWSEndpoint: false }),
          signal: AbortSignal.any([interrupted, AbortSignal.timeout(timeoutMs)]),
        }),
      catch: requestError,
    });
    if (!response.ok) {
      const text = yield* Effect.promise(() => response.text().catch(() => ''));
      return yield* Effect.fail(refusal(response.status, text));
    }
    const body: unknown = yield* Effect.tryPromise({ try: () => response.json(), catch: requestError });
    const content = isRecord(body) ? body.content : undefined;
    if (typeof content !== 'string' || content.length === 0) return yield* new SourceUnreadable({ message: `Browserless ${url}: no content` });
    if (botChallengeOf(content) !== null) return yield* Effect.fail(new ChallengeError(url));
    return content;
  });
