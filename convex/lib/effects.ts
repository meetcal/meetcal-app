import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';

import { errorMessage } from './errors';

export class AttemptFailed extends Data.TaggedError('AttemptFailed')<{ message: string; cause: unknown }> {}

const failed = (cause: unknown) => new AttemptFailed({ message: errorMessage(cause), cause });

export const attempting = <A>(work: () => Promise<A>): Effect.Effect<A, AttemptFailed> => Effect.tryPromise({ try: work, catch: failed });

export const computing = <A>(work: () => A): Effect.Effect<A, AttemptFailed> => Effect.try({ try: work, catch: failed });

export const thrownError = (failure: unknown): unknown => (failure instanceof AttemptFailed ? failure.cause : failure);

export const runHandler = <A, E>(action: Effect.Effect<A, E>): Promise<A> => Effect.runPromise(action.pipe(Effect.mapError(thrownError)));
