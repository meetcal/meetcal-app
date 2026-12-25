import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';

import { errorMessage } from '../../lib/errors';
import { fetchJson, fetchPdf, fetchText, originalError, postJson, requested, retrying, throttledOrTransient, type RetryPolicy } from './http';

export const TRANSIENT_RETRY: RetryPolicy = { attempts: 3, delayMs: (attempt) => 1_000 * attempt, retryIf: throttledOrTransient };

export class RequestGaveUp extends Data.TaggedError('RequestGaveUp')<{ message: string; cause: unknown }> {
  override readonly name = 'Error';
}

export function gaveUp(url: string, method = 'GET') {
  return (failure: unknown, attempts: number): RequestGaveUp => {
    const error = originalError(failure);
    const cause = error instanceof Error && 'cause' in error ? error.cause : undefined;
    const detail = cause instanceof Error
      ? ` (${('code' in cause ? `${String(cause.code)}: ` : '')}${cause.message})`
      : '';
    return new RequestGaveUp({ message: `${method} ${url} failed after ${attempts} attempt(s): ${errorMessage(error)}${detail}`, cause: error });
  };
}

const retryingRequest = <A>(send: () => Promise<A>, url: string, method?: string): Promise<A> =>
  Effect.runPromise(retrying(requested(send), TRANSIENT_RETRY, gaveUp(url, method)));

export const fetchTextRetrying = (url: string, timeoutMs?: number): Promise<string> => retryingRequest(() => fetchText(url, timeoutMs), url);

export const fetchPdfRetrying = (url: string, timeoutMs?: number): Promise<Uint8Array> => retryingRequest(() => fetchPdf(url, timeoutMs), url);

export const fetchJsonRetrying = (url: string, options?: { timeoutMs?: number; headers?: Record<string, string> }): Promise<unknown> =>
  retryingRequest(() => fetchJson(url, options), url);

export const postJsonRetrying = (url: string, body: unknown, options?: { timeoutMs?: number; headers?: Record<string, string> }): Promise<unknown> =>
  retryingRequest(() => postJson(url, body, options), url, 'POST');
