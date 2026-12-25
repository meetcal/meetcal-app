import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';

import { errorMessage } from '../../lib/errors';
import { originalError } from './http';

export class SourceUnreadable extends Data.TaggedError('SourceUnreadable')<{ message: string; cause?: unknown }> {
  override readonly name = 'Error';
}

const unreadable = (cause: unknown) => new SourceUnreadable({ message: errorMessage(cause), cause });

export const parsing = <A>(parse: () => A): Effect.Effect<A, SourceUnreadable> => Effect.try({ try: parse, catch: unreadable });

export const decoding = <A>(decode: () => Promise<A>): Effect.Effect<A, SourceUnreadable> => Effect.tryPromise({ try: decode, catch: unreadable });

export class StoreFailed extends Data.TaggedError('StoreFailed')<{ message: string; cause: unknown }> {}

export const storing = <A>(store: () => Promise<A>): Effect.Effect<A, StoreFailed> =>
  Effect.tryPromise({ try: store, catch: (cause) => new StoreFailed({ message: errorMessage(cause), cause }) });

function errorToReport(failure: unknown): unknown {
  if (failure instanceof StoreFailed) return failure.cause;
  if (failure instanceof SourceUnreadable && failure.cause !== undefined) return failure.cause;
  return originalError(failure);
}

export const runScraper = <A, E>(job: Effect.Effect<A, E>): Promise<A> => Effect.runPromise(job.pipe(Effect.mapError(errorToReport)));
