import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import * as Schedule from 'effect/Schedule';

import { errorMessage } from '../../lib/errors';

export const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36';
export const PAGE_TIMEOUT_MS = 30_000;
export const SLOW_SITE_TIMEOUT_MS = 60_000;
export const LARGE_FILE_TIMEOUT_MS = 120_000;

export type RequestOptions = { timeoutMs?: number; retry?: RetryPolicy | 'none'; signal?: AbortSignal };
type JsonOptions = RequestOptions & { headers?: Record<string, string> };

export function deadline(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([timeout, signal]) : timeout;
}

async function send(url: string, { timeoutMs = PAGE_TIMEOUT_MS, headers, signal }: JsonOptions, post?: { body: string }): Promise<Response> {
  const method = post ? 'POST' : 'GET';
  const response = await fetch(url, {
    method,
    headers: { 'User-Agent': USER_AGENT, ...headers },
    signal: deadline(timeoutMs, signal),
    ...(post && { body: post.body }),
  });
  if (!response.ok) throw new HttpStatusError(url, response.status, method);
  return response;
}

export class HttpStatusError extends Error {
  constructor(
    readonly url: string,
    readonly status: number,
    readonly method: 'GET' | 'POST' = 'GET',
  ) {
    super(`${method} ${url} failed with ${status}`);
    this.name = 'HttpStatusError';
  }
}

const getting = <T>(url: string, options: JsonOptions, read: (response: Response) => Promise<T>): Promise<T> =>
  answered(url, options, async () => read(await send(url, options)));

async function jsonOf(response: Response, request: string): Promise<unknown> {
  const text = await response.text();
  try {
    const answer: unknown = JSON.parse(text);
    return answer;
  } catch (error) {
    throw Object.assign(new Error(`${request} did not answer with JSON: ${errorMessage(error)}`), { cause: error });
  }
}

export const fetchJson = (url: string, { headers, ...options }: JsonOptions = {}): Promise<unknown> =>
  getting(url, { ...options, headers: { accept: 'application/json', ...headers } }, (response) => jsonOf(response, `GET ${url}`));

export const postJson = (url: string, body: unknown, { headers, ...options }: JsonOptions = {}): Promise<unknown> =>
  answered(
    url,
    options,
    async () => {
      const json = { accept: 'application/json', 'content-type': 'application/json', ...headers };
      return await jsonOf(await send(url, { ...options, headers: json }, { body: JSON.stringify(body) }), `POST ${url}`);
    },
    'POST',
  );

export const fetchText = (url: string, options: RequestOptions = {}): Promise<string> => getting(url, options, (response) => response.text());

export const fetchBytes = (url: string, options: RequestOptions = {}): Promise<Uint8Array> => getting(url, options, async (response) => new Uint8Array(await response.arrayBuffer()));

const PDF_HEADER_WINDOW = 1024;

export const fetchPdf = (url: string, options: RequestOptions = {}): Promise<Uint8Array> =>
  getting(url, { ...options, headers: { accept: 'application/pdf' } }, async (response) => {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.length, PDF_HEADER_WINDOW)).includes('%PDF-')) {
      throw new Error(`GET ${url} returned ${response.headers.get('content-type') ?? 'no content type'}, not a PDF (${bytes.length} bytes)`);
    }
    return bytes;
  });

export function absoluteUrl(href: string, base: string): string {
  return new URL(href, base).toString();
}

const TRANSIENT_CODES = new Set(['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET']);

export class RequestFailed extends Data.TaggedError('RequestFailed')<{ message: string; cause: unknown }> {}

export type RequestError = HttpStatusError | RequestFailed;

export const requestError = (error: unknown): RequestError =>
  error instanceof HttpStatusError ? error : new RequestFailed({ message: errorMessage(error), cause: error });

export const originalError = (error: unknown): unknown => (error instanceof RequestFailed ? error.cause : error);

export const requested = <A>(send: (signal: AbortSignal) => Promise<A>): Effect.Effect<A, RequestError> => Effect.tryPromise({ try: send, catch: requestError });

export const requestedText = (url: string) => requested((signal) => fetchText(url, { signal }));

export function retryable(failure: unknown): boolean {
  const error = originalError(failure);
  if (!(error instanceof Error)) return false;
  if (error.name === 'TimeoutError') return true;
  const coded = error instanceof TypeError && 'cause' in error ? error.cause : error;
  return coded instanceof Error && 'code' in coded && TRANSIENT_CODES.has(String(coded.code));
}

export function throttledOrTransient(failure: unknown): boolean {
  const answer = originalError(failure);
  const error = answer instanceof RequestGaveUp ? answer.cause : answer;
  if (error instanceof HttpStatusError) return error.status === 429 || error.status >= 500;
  return retryable(error);
}

export type RetryPolicy = {
  attempts: number;
  delayMs: (attempt: number) => number;
  retryIf?: (error: unknown) => boolean;
};

export const retrying = <A, E, F = E>(
  work: Effect.Effect<A, E>,
  { attempts, delayMs, retryIf = () => true }: RetryPolicy,
  giveUp: (error: E, attempts: number) => E | F = (error) => error,
): Effect.Effect<A, E | F> =>
  Effect.suspend(() => {
    let made = 0;
    const attempt = Effect.suspend(() => {
      made += 1;
      return work;
    });
    const schedule = Schedule.recurs(attempts - 1).pipe(Schedule.addDelay(() => Effect.sync(() => delayMs(made))));
    return attempt.pipe(
      Effect.retry({ while: retryIf, schedule }),
      Effect.mapError((error) => giveUp(error, made)),
    );
  });

export const withRetries = <T>(run: () => Promise<T>, policy: RetryPolicy, giveUp?: (error: unknown, attempts: number) => unknown, signal?: AbortSignal): Promise<T> =>
  Effect.runPromise(retrying(Effect.tryPromise({ try: run, catch: (error) => error }), policy, giveUp), { signal });

export const TRANSIENT_RETRY: RetryPolicy = { attempts: 3, delayMs: (attempt) => 1_000 * attempt, retryIf: throttledOrTransient };

export const THROTTLED_RETRY: RetryPolicy = { attempts: 4, delayMs: (attempt) => 2 ** attempt * 1_000, retryIf: throttledOrTransient };

export class RequestGaveUp extends Data.TaggedError('RequestGaveUp')<{ message: string; cause: unknown }> {
  override readonly name = 'Error';
}

export function gaveUp(url: string, method = 'GET') {
  return (failure: unknown, attempts: number): RequestGaveUp => {
    const error = originalError(failure);
    const cause = error instanceof Error && 'cause' in error ? error.cause : undefined;
    const detail = cause instanceof Error ? ` (${'code' in cause ? `${String(cause.code)}: ` : ''}${cause.message})` : '';
    return new RequestGaveUp({ message: `${method} ${url} failed after ${attempts} attempt(s): ${errorMessage(error)}${detail}`, cause: error });
  };
}

export function answered<T>(url: string, { retry = TRANSIENT_RETRY, signal }: RequestOptions, read: () => Promise<T>, method = 'GET'): Promise<T> {
  if (retry === 'none') return read();
  const giveUp = (error: unknown, attempts: number) => (throttledOrTransient(error) || error instanceof TypeError ? gaveUp(url, method)(error, attempts) : error);
  return withRetries(read, retry, giveUp, signal);
}
