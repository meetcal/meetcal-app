import type * as Effect from 'effect/Effect';

import { promised } from '@/lib/effects';

export const promising =
  <Asked extends readonly unknown[], A, E>(work: (...asked: Asked) => Effect.Effect<A, E>) =>
  (...asked: Asked): Promise<A> =>
    promised(work(...asked));
