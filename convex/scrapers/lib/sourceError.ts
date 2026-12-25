import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';

import { AttemptFailed, attempting, thrownError } from '../../lib/attempt';
import { errorMessage } from '../../lib/errors';
import { originalError } from './http';

export class SourceUnreadable extends Data.TaggedError('SourceUnreadable')<{ message: string; cause?: unknown }> {
  override readonly name = 'Error';
}

const unreadable = (cause: unknown) => new SourceUnreadable({ message: errorMessage(cause), cause });

export const parsing = <A>(parse: () => A): Effect.Effect<A, SourceUnreadable> => Effect.try({ try: parse, catch: unreadable });

export const decoding = <A>(decode: () => Promise<A>): Effect.Effect<A, SourceUnreadable> => Effect.tryPromise({ try: decode, catch: unreadable });

export const storing = attempting;

function errorToReport(failure: unknown): unknown {
  if (failure instanceof AttemptFailed) return thrownError(failure);
  if (failure instanceof SourceUnreadable && failure.cause !== undefined) return failure.cause;
  return originalError(failure);
}

export const runScraper = <A, E>(job: Effect.Effect<A, E>): Promise<A> => Effect.runPromise(job.pipe(Effect.mapError(errorToReport)));
