import { isRecord } from '@/lib/is-record';
import { accessPassFor, awaitsAccessPassSource, isPremiumCall, readerHasNoEntitlement } from '@/lib/api/premium-queries';
import {
  REQUEST_INACTIVITY_TIMEOUT_MS,
  startInactivityTimer,
  withReadRetries,
  type ReadFailureFacts,
} from '@/lib/api/network-policy';
import { e2eAnswer } from '@/lib/api/e2e-rows';
import { callApi, retriesReads, TransportRequestError, type ApiCall } from '@/lib/api/transport';
import { isNetworkAvailable } from '@/lib/networkUtils';
import { sampleServerClockWhenStale } from '@/lib/api/server-clock';

const SLOW_API_LOG_THRESHOLD_MS = 500;

export function requireToken(token: string | null | undefined, label: string): string {
  if (typeof token !== 'string' || token.trim().length === 0) {
    throw new Error(`${label} requires an auth token`);
  }
  return token;
}

export class MeetCalApiError extends Error {
  status: number;
  body: string;
  retryAfterSeconds?: number;

  constructor(message: string, status: number, body: string, retryAfterSeconds?: number) {
    super(message);
    this.name = 'MeetCalApiError';
    this.status = status;
    this.body = body;
    if (retryAfterSeconds !== undefined) this.retryAfterSeconds = retryAfterSeconds;
  }
}

export class MeetCalApiTimeoutError extends Error {
  path: string;
  timeoutMs: number;

  constructor(method: string, path: string, timeoutMs: number, message?: string) {
    super(message ?? `${method} ${path} received nothing for ${timeoutMs}ms`);
    this.name = 'MeetCalApiTimeoutError';
    this.path = path;
    this.timeoutMs = timeoutMs;
  }
}

function methodLabel(call: ApiCall): string {
  return call.kind === 'mutation' || call.kind === 'action' ? 'POST' : 'GET';
}

export async function request(call: ApiCall, timeoutMs: number = REQUEST_INACTIVITY_TIMEOUT_MS): Promise<unknown> {
  if (call.kind !== 'query' || call.token || !isPremiumCall(call.fn, call.args)) return sendWithPolicy(call, timeoutMs);
  const answer = e2eAnswer(call.fn);
  if (answer) return answer;
  if (awaitsAccessPassSource()) await failWhenOffline();
  const pass = await accessPassFor(call.fn, call.args);
  if (pass === undefined) {
    await failWhenOffline();
    const awaited = await accessPassFor(call.fn, call.args, { retry: true });
    if (awaited === undefined) throw readerHasNoEntitlement() ? accessPassRequired(call) : connectionFailure();
    return await sendWithPolicy(withPass(call, awaited), timeoutMs);
  }
  try {
    return await sendWithPolicy(withPass(call, pass), timeoutMs);
  } catch (error) {
    if (!(error instanceof MeetCalApiError) || (error.status !== 401 && error.status !== 403)) throw error;
    const fresh = await accessPassFor(call.fn, call.args, { refused: pass, retry: true });
    if (fresh === undefined || fresh === pass) throw error;
    return await sendWithPolicy(withPass(call, fresh), timeoutMs);
  }
}

function withPass(call: ApiCall, pass: string): ApiCall {
  return { ...call, args: { ...call.args, pass } };
}

async function failWhenOffline(): Promise<void> {
  if (!(await isNetworkAvailable())) throw connectionFailure();
}

function connectionFailure(): TypeError {
  return new TypeError('Network request failed');
}

function accessPassRequired(call: ApiCall): MeetCalApiError {
  const body = JSON.stringify({ status: 401, error: 'access pass required' });
  return new MeetCalApiError(`${call.kind} ${call.path} failed with 401`, 401, body);
}

export function readFailureFacts(error: unknown): ReadFailureFacts {
  if (error instanceof MeetCalApiTimeoutError) return { status: null, timedOut: true };
  if (error instanceof MeetCalApiError) return { status: error.status, timedOut: false };
  return { status: null, timedOut: false };
}

function sendWithPolicy(call: ApiCall, timeoutMs: number): Promise<unknown> {
  if (call.kind !== 'query' || !retriesReads()) return send(call, timeoutMs);
  return withReadRetries(() => send(call, timeoutMs), {
    classify: readFailureFacts,
    isOnline: isNetworkAvailable,
  });
}

function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

let requestsSent = 0;

export function apiRequestsStarted(): number {
  return requestsSent;
}

async function send(call: ApiCall, timeoutMs: number): Promise<unknown> {
  requestsSent += 1;
  const startedAt = now();
  const abort = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let rejectTimeout: (error: Error) => void = () => undefined;
  const timeout = new Promise<never>((_, reject) => {
    rejectTimeout = reject;
  });
  const watchdog = startInactivityTimer(timeoutMs, () => {
    rejectTimeout(new MeetCalApiTimeoutError(methodLabel(call), call.path, timeoutMs));
    abort?.abort();
  });
  sampleServerClockWhenStale();

  try {
    const sent: ApiCall = { ...call, onProgress: watchdog.touch, ...(abort ? { signal: abort.signal } : {}) };
    return await Promise.race([callApi(sent), timeout]);
  } catch (error) {
    if (error instanceof TransportRequestError) {
      throw new MeetCalApiError(error.message, error.status, error.body);
    }
    throw error;
  } finally {
    watchdog.stop();
    if (typeof __DEV__ !== 'undefined' && __DEV__) {
      const elapsedMs = Math.round(now() - startedAt);
      if (elapsedMs >= SLOW_API_LOG_THRESHOLD_MS) {
        console.info('[perf] slow api request', { elapsedMs, path: call.path, fn: call.fn });
      }
    }
  }
}

export function readQuery(path: string, fn: string, args: Record<string, unknown> = {}): Promise<unknown> {
  return request({ path, fn, kind: 'query', args });
}

function parseJsonText(text: string, path: string): unknown {
  if (text.length === 0) throw new Error(`${path} returned an empty body`);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${path} returned invalid JSON`);
  }
}

export function decodeJsonText(value: unknown, path: string): unknown {
  if (isRecord(value) && 'json' in value) {
    const { json } = value;
    if (typeof json !== 'string') throw new Error(`${path} returned a non-text json field`);
    return parseJsonText(json, path);
  }
  return value;
}

export function userCall(
  path: string,
  fn: string,
  kind: ApiCall['kind'],
  token: string,
  args: Record<string, unknown> = {},
): Promise<unknown> {
  return request({ path, fn, kind, args, token });
}
