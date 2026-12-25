import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';

import { errorMessage } from '../../lib/errors';
import { originalError } from './http';

export class SourceUnreadable extends Data.TaggedError('SourceUnreadable')<{ message: string; cause?: unknown }> {
  override readonly name = 'Error';
}

export const parsing = <A>(parse: () => A): Effect.Effect<A, SourceUnreadable> =>
  Effect.try({ try: parse, catch: (cause) => new SourceUnreadable({ message: errorMessage(cause), cause }) });

const errorToReport = (failure: unknown): unknown =>
  failure instanceof SourceUnreadable && failure.cause !== undefined ? failure.cause : originalError(failure);

export const runScraper = <A, E>(job: Effect.Effect<A, E>): Promise<A> => Effect.runPromise(job.pipe(Effect.mapError(errorToReport)));
