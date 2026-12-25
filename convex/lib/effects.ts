import * as Cause from 'effect/Cause';
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import type { Scope } from 'effect/Scope';

import { errorMessage } from './errors';

export class AttemptFailed extends Data.TaggedError('AttemptFailed')<{ message: string; cause: unknown }> {}

const failed = (cause: unknown) => new AttemptFailed({ message: errorMessage(cause), cause });

export const attempting = <A>(work: () => Promise<A>): Effect.Effect<A, AttemptFailed> => Effect.tryPromise({ try: work, catch: failed });

export const computing = <A>(work: () => A): Effect.Effect<A, AttemptFailed> => Effect.try({ try: work, catch: failed });

export const thrownError = (failure: unknown): unknown => (failure instanceof AttemptFailed ? failure.cause : failure);

export const rejectionOf = (cause: Cause.Cause<unknown>): unknown => thrownError(Cause.squash(cause));

export const andAlways = <A, E, F>(work: Effect.Effect<A, E>, after: Effect.Effect<unknown, F>): Effect.Effect<A, E | F> =>
  Effect.exit(work).pipe(Effect.flatMap((outcome) => Effect.andThen(after, outcome)));

export const runHandler = <A, E>(action: Effect.Effect<A, E>): Promise<A> => Effect.runPromise(action.pipe(Effect.mapError(thrownError)));

const timedOut = () => new DOMException('The operation was aborted due to timeout', 'TimeoutError');

export const requestSignal = (timeoutMs: number): Effect.Effect<AbortSignal, never, Scope> =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const controller = new AbortController();
      return { controller, timer: setTimeout(() => controller.abort(timedOut()), timeoutMs) };
    }),
    ({ controller, timer }) =>
      Effect.sync(() => {
        clearTimeout(timer);
        if (!controller.signal.aborted) controller.abort();
      }),
  ).pipe(Effect.map(({ controller }) => controller.signal));
