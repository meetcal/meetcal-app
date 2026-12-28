import * as Effect from 'effect/Effect';

import { thrownError } from '@/lib/effects';

export const promised = <A, E>(work: Effect.Effect<A, E>): Promise<A> => Effect.runPromise(work.pipe(Effect.mapError(thrownError)));

export const promising =
  <Asked extends readonly unknown[], A, E>(work: (...asked: Asked) => Effect.Effect<A, E>) =>
  (...asked: Asked): Promise<A> =>
    promised(work(...asked));
