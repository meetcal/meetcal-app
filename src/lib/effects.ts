import * as Effect from 'effect/Effect';

export type Caught = { message: string; cause: unknown };

export const caught = (cause: unknown): Caught => ({ message: cause instanceof Error ? cause.message : String(cause), cause });

export const thrownError = (failure: unknown): unknown => (failure instanceof Error && Object.hasOwn(failure, 'cause') ? failure.cause : failure);

export const promised = <A, E>(work: Effect.Effect<A, E>): Promise<A> => Effect.runPromise(work.pipe(Effect.mapError(thrownError)));
