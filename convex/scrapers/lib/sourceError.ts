import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';

import { errorMessage } from '../../lib/errors';

export class SourceUnreadable extends Data.TaggedError('SourceUnreadable')<{ message: string; cause?: unknown }> {}

export const parsing = <A>(parse: () => A): Effect.Effect<A, SourceUnreadable> =>
  Effect.try({ try: parse, catch: (cause) => new SourceUnreadable({ message: errorMessage(cause), cause }) });
