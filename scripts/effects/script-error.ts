import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';

import { errorMessage } from '../../convex/lib/errors';

export class ScriptError extends Data.TaggedError('ScriptError')<{ message: string; cause?: unknown }> {}

export class UsageError extends Data.TaggedError('UsageError')<{ message: string }> {}

const scriptFailure = (cause: unknown) => new ScriptError({ message: errorMessage(cause), cause });

export const attempt = <A>(run: () => A): Effect.Effect<A, ScriptError> =>
  Effect.try({ try: run, catch: scriptFailure });

export const attemptAsync = <A>(run: (signal: AbortSignal) => Promise<A>): Effect.Effect<A, ScriptError> =>
  Effect.tryPromise({ try: run, catch: scriptFailure });
