import { fetchJson, fetchPdf, fetchText, postJson, throttledOrTransient, withRetries, type RetryPolicy } from './http';
import { errorMessage } from '../../lib/errors';

export const TRANSIENT_RETRY: RetryPolicy = { attempts: 3, delayMs: (attempt) => 1_000 * attempt, retryIf: throttledOrTransient };

export function gaveUp(url: string, method = 'GET') {
  return (error: unknown, attempts: number) => {
    const cause = error instanceof Error && 'cause' in error ? error.cause : undefined;
    const detail = cause instanceof Error
      ? ` (${('code' in cause ? `${String(cause.code)}: ` : '')}${cause.message})`
      : '';
    return Object.assign(new Error(`${method} ${url} failed after ${attempts} attempt(s): ${errorMessage(error)}${detail}`), { cause: error });
  };
}

export async function fetchTextRetrying(url: string, timeoutMs?: number): Promise<string> {
  return await withRetries(() => fetchText(url, timeoutMs), TRANSIENT_RETRY, gaveUp(url));
}

export async function fetchPdfRetrying(url: string, timeoutMs?: number): Promise<Uint8Array> {
  return await withRetries(() => fetchPdf(url, timeoutMs), TRANSIENT_RETRY, gaveUp(url));
}

export async function fetchJsonRetrying(url: string, options?: { timeoutMs?: number; headers?: Record<string, string> }): Promise<unknown> {
  return await withRetries(() => fetchJson(url, options), TRANSIENT_RETRY, gaveUp(url));
}

export async function postJsonRetrying(url: string, body: unknown, options?: { timeoutMs?: number; headers?: Record<string, string> }): Promise<unknown> {
  return await withRetries(() => postJson(url, body, options), TRANSIENT_RETRY, gaveUp(url, 'POST'));
}
