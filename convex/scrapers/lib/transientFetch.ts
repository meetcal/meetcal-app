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

type JsonOptions = { timeoutMs?: number; headers?: Record<string, string> };

const retried = <A>(send: () => Promise<A>, url: string, method?: string) => retrying(requested(send), TRANSIENT_RETRY, gaveUp(url, method));

export const jsonRetried = (url: string, options?: JsonOptions) => retried(() => fetchJson(url, options), url);

export const pdfRetried = (url: string, timeoutMs?: number) => retried(() => fetchPdf(url, timeoutMs), url);

export const fetchTextRetrying = (url: string, timeoutMs?: number): Promise<string> => Effect.runPromise(retried(() => fetchText(url, timeoutMs), url));

export const fetchPdfRetrying = (url: string, timeoutMs?: number): Promise<Uint8Array> => Effect.runPromise(pdfRetried(url, timeoutMs));

export const fetchJsonRetrying = (url: string, options?: JsonOptions): Promise<unknown> => Effect.runPromise(jsonRetried(url, options));

export const postJsonRetrying = (url: string, body: unknown, options?: JsonOptions): Promise<unknown> =>
  Effect.runPromise(retried(() => postJson(url, body, options), url, 'POST'));
