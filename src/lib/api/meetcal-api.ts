import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';

import { caught, promised, type Caught } from '@/lib/effects';
import { isRecord } from '@/lib/is-record';
import { accessPass, accessPassGeneration, awaitsAccessPassSource, isPremiumCall, passCheckAnswered, type PassProblem } from '@/lib/api/premium-queries';
import { SubscriptionUnchecked } from '@/lib/subscription-unchecked';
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

  constructor(message: string, status: number, body: string) {
    super(message);
    this.name = 'MeetCalApiError';
    this.status = status;
    this.body = body;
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

class RequestDropped extends Data.TaggedError('RequestDropped')<Caught> {}

type ApiFailure = MeetCalApiError | MeetCalApiTimeoutError | RequestDropped;

class AnswerUnreadable extends Data.TaggedError('AnswerUnreadable')<Caught> {}

export type ReadFailure = ApiFailure | AnswerUnreadable;

export const reading = <A>(read: () => A): Effect.Effect<A, AnswerUnreadable> =>
  Effect.try({ try: read, catch: (cause) => new AnswerUnreadable(caught(cause)) });

const requestDropped = (cause: unknown) => new RequestDropped(caught(cause));

const connectionFailure = () => requestDropped(new TypeError('Network request failed'));

function apiFailure(error: unknown): ApiFailure {
  if (error instanceof TransportRequestError) return new MeetCalApiError(error.message, error.status, error.body);
  return requestDropped(error);
}

function accessPassRequired(call: ApiCall): MeetCalApiError {
  const body = JSON.stringify({ status: 401, error: 'access pass required' });
  return new MeetCalApiError(`${call.kind} ${call.path} failed with 401`, 401, body);
}

export const isPassRefusal = (failure: unknown) => failure instanceof MeetCalApiError && (failure.status === 401 || failure.status === 403);

const failWhenOffline = Effect.promise(() => isNetworkAvailable()).pipe(Effect.flatMap((online) => (online ? Effect.void : Effect.fail(connectionFailure()))));

const withoutPass = (refusal: ApiFailure) => Effect.catch(({ problem }: { problem: PassProblem }): Effect.Effect<never, ApiFailure> => {
  if (problem === 'refused') return Effect.fail(refusal);
  if (problem === 'unreachable') return Effect.fail(connectionFailure());
  return failWhenOffline.pipe(Effect.andThen(Effect.fail(requestDropped(new SubscriptionUnchecked()))));
});

const passAfterWaiting = (call: ApiCall) =>
  failWhenOffline.pipe(
    Effect.andThen(accessPass({ retry: true }).pipe(withoutPass(accessPassRequired(call)))),
  );

export const requested = Effect.fnUntraced(function* (call: ApiCall, timeoutMs: number = REQUEST_INACTIVITY_TIMEOUT_MS) {
  if (call.kind !== 'query' || call.token || !isPremiumCall(call.fn, call.args)) return yield* sentWithPolicy(call, timeoutMs);
  const sample = e2eAnswer(call.fn);
  if (sample) return sample;
  const generation = accessPassGeneration();
  if (awaitsAccessPassSource()) yield* failWhenOffline;
  const held = yield* Effect.result(accessPass());
  if (generation !== accessPassGeneration()) return yield* Effect.fail(connectionFailure());
  const sentWith = (pass: string) => sentWithPolicy({ ...call, args: { ...call.args, pass } }, timeoutMs, generation).pipe(
    Effect.flatMap((answer) => generation === accessPassGeneration() ? Effect.succeed(answer) : Effect.fail(connectionFailure())),
  );
  if (Result.isFailure(held)) return yield* sentWith(yield* passAfterWaiting(call));
  const pass = held.success;
  return yield* sentWith(pass).pipe(
    Effect.catchIf((failure) => generation === accessPassGeneration() && isPassRefusal(failure), (refusal) =>
      accessPass({ refused: pass, retry: true }).pipe(
        withoutPass(refusal),
        Effect.flatMap((fresh) => (fresh === pass ? Effect.fail(refusal) : sentWith(fresh))),
      ),
    ),
  );
});

export function request(call: ApiCall, timeoutMs?: number): Promise<unknown> {
  return promised(requested(call, timeoutMs));
}

function readFailureFacts(failure: ApiFailure): ReadFailureFacts {
  return { status: failure instanceof MeetCalApiError ? failure.status : null, timedOut: failure instanceof MeetCalApiTimeoutError };
}

const ACCESS_PASS_FUNCTION = 'accessPass:pass';

function sentWithPolicy(call: ApiCall, timeoutMs: number, generation?: number): Effect.Effect<unknown, ApiFailure> {
  const askedIn = accessPassGeneration();
  const noted = (failure: ApiFailure) => Effect.sync(() => {
    if (call.fn === ACCESS_PASS_FUNCTION && failure instanceof MeetCalApiError) passCheckAnswered(askedIn);
  });
  const attempt = Effect.suspend(() => generation !== undefined && generation !== accessPassGeneration()
    ? Effect.fail(connectionFailure())
    : sent(call, timeoutMs).pipe(Effect.tapError(noted)));
  if (call.kind !== 'query' || !retriesReads()) return attempt;
  return withReadRetries(attempt, { classify: readFailureFacts, isOnline: isNetworkAvailable });
}

function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

let requestsSent = 0;

export function apiRequestsStarted(): number {
  return requestsSent;
}

const answerBeforeSilence = (call: ApiCall, timeoutMs: number) =>
  Effect.callback<unknown, ApiFailure>((resume) => {
    const abort = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const watchdog = startInactivityTimer(timeoutMs, () => {
      abort?.abort();
      resume(Effect.fail(new MeetCalApiTimeoutError(methodLabel(call), call.path, timeoutMs)));
    });
    sampleServerClockWhenStale();
    const answer = async () => callApi({ ...call, onProgress: watchdog.touch, ...(abort ? { signal: abort.signal } : {}) });
    answer()
      .finally(watchdog.stop)
      .then(
        (value) => resume(Effect.succeed(value)),
        (error: unknown) => resume(Effect.fail(apiFailure(error))),
      );
    return Effect.sync(() => {
      watchdog.stop();
      abort?.abort();
    });
  });

function logWhenSlow(call: ApiCall, startedAt: number): void {
  if (typeof __DEV__ === 'undefined' || !__DEV__) return;
  const elapsedMs = Math.round(now() - startedAt);
  if (elapsedMs >= SLOW_API_LOG_THRESHOLD_MS) console.info('[perf] slow api request', { elapsedMs, path: call.path, fn: call.fn });
}

const sent = (call: ApiCall, timeoutMs: number): Effect.Effect<unknown, ApiFailure> =>
  Effect.suspend(() => {
    requestsSent += 1;
    const startedAt = now();
    return answerBeforeSilence(call, timeoutMs).pipe(Effect.ensuring(Effect.sync(() => logWhenSlow(call, startedAt))));
  });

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
  const json = isRecord(value) ? value.json : undefined;
  if (typeof json !== 'string') throw new Error(`${path} returned a non-text json field`);
  return parseJsonText(json, path);
}

export function userCall(
  path: string,
  fn: string,
  kind: ApiCall['kind'],
  token: string,
  args: Record<string, unknown> = {},
  timeoutMs?: number,
): Promise<unknown> {
  return request({ path, fn, kind, args, token }, timeoutMs);
}
