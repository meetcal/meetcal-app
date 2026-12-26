import type * as Effect from 'effect/Effect';

import { promised } from '@/lib/effects';
import * as savedSessionsOutbox from '@/lib/saved-sessions-outbox';

const promising =
  <Asked extends readonly unknown[], A, E>(work: (...asked: Asked) => Effect.Effect<A, E>) =>
  (...asked: Asked): Promise<A> =>
    promised(work(...asked));

export const promisedOutbox = (outbox: typeof savedSessionsOutbox) => ({
  ...outbox,
  readOutbox: promising(outbox.storedOutbox),
  markSessionPut: promising(outbox.sessionPutQueued),
  markSessionBatch: promising(outbox.sessionBatchQueued),
  markSessionDelete: promising(outbox.sessionDeleteQueued),
  markResetPending: promising(outbox.resetQueued),
  clearSessionPending: promising(outbox.pendingSessionCleared),
  finishLocalEdit: promising(outbox.localEditFinished),
  adoptPreOutboxSessions: promising(outbox.preOutboxSessionsAdopted),
  flushOutbox: promising(outbox.outboxFlushed),
});

export type PromisedOutbox = ReturnType<typeof promisedOutbox>;

export const {
  readOutbox,
  markSessionPut,
  markSessionBatch,
  markSessionDelete,
  markResetPending,
  clearSessionPending,
  finishLocalEdit,
  adoptPreOutboxSessions,
  flushOutbox,
} = promisedOutbox(savedSessionsOutbox);
