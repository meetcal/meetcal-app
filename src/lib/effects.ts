import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';

export type Caught = { message: string; cause: unknown };

export const caught = (cause: unknown): Caught => ({ message: cause instanceof Error ? cause.message : String(cause), cause });

export class AttemptFailed extends Data.TaggedError('AttemptFailed')<Caught> {}

export const attempting = <A>(work: () => Promise<A>): Effect.Effect<A, AttemptFailed> =>
  Effect.tryPromise({ try: () => work(), catch: (cause) => new AttemptFailed(caught(cause)) });

export const bugsAsFailures = <A, E, R>(work: Effect.Effect<A, E, R>): Effect.Effect<A, E | AttemptFailed, R> =>
  work.pipe(Effect.catchDefect((bug) => Effect.fail(new AttemptFailed(caught(bug)))));

export const bugsReported =
  (message: string) =>
  <A, E, R>(work: Effect.Effect<A, E, R>): Effect.Effect<A, E | AttemptFailed, R> =>
    work.pipe(
      Effect.tapDefect((bug) => Effect.sync(() => console.error(message, bug))),
      bugsAsFailures,
    );

export const thrownError = (failure: unknown): unknown => (failure instanceof Error && Object.hasOwn(failure, 'cause') ? failure.cause : failure);

export const tryQuietly = (work: () => Promise<unknown>): void => {
  Effect.runFork(attempting(work).pipe(Effect.ignore));
};

export const promised = <A, E>(work: Effect.Effect<A, E>): Promise<A> => Effect.runPromise(work.pipe(Effect.mapError(thrownError)));
