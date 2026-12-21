import { isRecord } from '../../lib/json';
import { botChallengeOf } from './botChallenge';
import { HttpStatusError } from './http';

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

export async function fetchUnblockedHtml(url: string, token: string, timeoutMs: number): Promise<string> {
  if (!token) throw new Error('fetchUnblockedHtml: empty Browserless token');
  const response = await fetch(UNBLOCK_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ url, content: true, cookies: false, screenshot: false, browserWSEndpoint: false }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    const body = (await response.text().catch(() => '')).replace(/\s+/g, ' ').trim().slice(0, 200);
    if (isQuotaRefusal(response.status, body)) throw new BrowserlessQuotaError(response.status, body);
    if (response.status === 401 || response.status === 403) throw new BrowserlessKeyError(response.status, body);
    throw new HttpStatusError(UNBLOCK_URL, response.status);
  }
  const body: unknown = await response.json();
  const content = isRecord(body) ? body.content : undefined;
  if (typeof content !== 'string' || content.length === 0) throw new Error(`Browserless ${url}: no content`);
  if (botChallengeOf(content) !== null) throw new ChallengeError(url);
  return content;
}
