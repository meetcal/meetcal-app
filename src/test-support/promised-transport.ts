import * as Effect from 'effect/Effect';

import {
  callApi as callAnswered,
  convexTransport as convexAnswered,
  setApiTransportForTests as setTransport,
  type ApiCall,
  type TestTransportOptions,
  type Transport,
} from '@/lib/api/transport';
import { TransportRequestError } from '@/lib/api/transport-error';
import { AttemptFailed, caught } from '@/lib/effects';
import { promising } from '@/test-support/promising';

export type SentCall = ApiCall & { signal?: AbortSignal };

export type PromisedTransport = (call: SentCall) => Promise<unknown>;

export const answering =
  (transport: PromisedTransport): Transport =>
  (call) =>
    Effect.tryPromise({
      try: (signal) => transport({ ...call, signal }),
      catch: (cause) => (cause instanceof TransportRequestError ? cause : new AttemptFailed(caught(cause))),
    });

export function setApiTransportForTests(transport: PromisedTransport | null, options?: TestTransportOptions): void {
  setTransport(transport && answering(transport), options);
}

export const callApi = promising(callAnswered);
export const convexTransport = promising(convexAnswered);
