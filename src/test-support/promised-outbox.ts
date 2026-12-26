import * as savedSessionsOutbox from '@/lib/saved-sessions-outbox';
import { promising } from '@/test-support/promising';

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
  requeueLostSessions: promising(outbox.lostSessionsRequeued),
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
  requeueLostSessions,
  flushOutbox,
} = promisedOutbox(savedSessionsOutbox);
