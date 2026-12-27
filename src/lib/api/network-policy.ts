import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Result from 'effect/Result';

export const REQUEST_INACTIVITY_TIMEOUT_MS = 10_000;
export const READ_MAX_ATTEMPTS = 3;
const READ_RETRY_BASE_DELAY_MS = 1_000;
export const READ_RETRY_MAX_DELAY_MS = 4_000;
export const WAITING_FOR_CONNECTION_AFTER_MS = 3_000;

const RETRYABLE_HTTP_STATUSES: ReadonlySet<number> = new Set([408, 429, 502, 503, 504]);

export type InactivityTimer = {
  touch: () => void;
  stop: () => void;
};

export function startInactivityTimer(limitMs: number, onSilence: () => void): InactivityTimer {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  const arm = () => {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      if (stopped) return;
      stopped = true;
      onSilence();
    }, limitMs);
  };
  arm();
  return {
    touch: () => {
      if (!stopped) arm();
    },
    stop: () => {
      stopped = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
    },
  };
}

export const settledWithin = <A>(settling: () => Promise<A>, ms: number): Effect.Effect<A | null> =>
  ms <= 0 ? Effect.succeed(null) : Effect.promise(settling).pipe(Effect.timeoutOption(ms), Effect.map(Option.getOrNull));

export function readRetryDelayMs(failedAttempt: number, random: () => number = Math.random): number {
  const exponential = READ_RETRY_BASE_DELAY_MS * 2 ** Math.max(0, failedAttempt - 1);
  const capped = Math.min(exponential, READ_RETRY_MAX_DELAY_MS);
  const jittered = capped / 2 + random() * (capped / 2);
  return Math.min(Math.max(Math.round(jittered), 0), READ_RETRY_MAX_DELAY_MS);
}

export type ReadFailureFacts = {
  status: number | null;
  timedOut: boolean;
};

export function isRetryableReadFailure({ status, timedOut }: ReadFailureFacts): boolean {
  if (timedOut) return true;
  if (status === null) return true;
  return RETRYABLE_HTTP_STATUSES.has(status);
}

type ReadRetryOptions<E> = {
  maxAttempts?: number;
  classify: (failure: E) => ReadFailureFacts;
  isOnline: Effect.Effect<boolean, unknown>;
  wait?: (ms: number) => Effect.Effect<void>;
  random?: () => number;
};

export const withReadRetries = Effect.fnUntraced(function* <A, E>(
  run: Effect.Effect<A, E>,
  { maxAttempts = READ_MAX_ATTEMPTS, classify, isOnline, wait = Effect.sleep, random }: ReadRetryOptions<E>,
) {
  const online = isOnline.pipe(Effect.catch(() => Effect.succeed(true)));
  for (let attempt = 1; ; attempt += 1) {
    const read = yield* Effect.result(run);
    if (Result.isSuccess(read)) return read.success;
    if (attempt >= maxAttempts || !isRetryableReadFailure(classify(read.failure))) return yield* Effect.fail(read.failure);
    if (!(yield* online)) return yield* Effect.fail(read.failure);
    yield* wait(readRetryDelayMs(attempt, random));
    if (!(yield* online)) return yield* Effect.fail(read.failure);
  }
});
