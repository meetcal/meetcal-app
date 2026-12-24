import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';

import { errorMessage } from '../../convex/lib/errors';

export class ScriptError extends Data.TaggedError('ScriptError')<{ message: string; cause?: unknown }> {}

export class UsageError extends Data.TaggedError('UsageError')<{ message: string }> {}

export const attempt = <A>(run: () => A): Effect.Effect<A, ScriptError> =>
  Effect.try({ try: run, catch: (cause) => new ScriptError({ message: errorMessage(cause), cause }) });
