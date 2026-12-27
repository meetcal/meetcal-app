import * as Effect from 'effect/Effect';

import type { ApiCall, Transport } from '@/lib/api/transport';
import { TransportRequestError } from '@/lib/api/transport-error';
import { AttemptFailed, caught } from '@/lib/effects';
import { isRecord } from '@/lib/is-record';

export type TransportFault =
  | { kind: 'pass' }
  | { kind: 'network' }
  | { kind: 'hang' }
  | { kind: 'delay'; ms: number }
  | { kind: 'status'; status: number }
  | { kind: 'transient' }
  | { kind: 'garbage'; value: unknown }
  | { kind: 'truncate' };

export type FaultPicker = (call: ApiCall) => TransportFault;

function truncated(answer: unknown): { json: string } {
  const text =
    isRecord(answer) && typeof answer.json === 'string' ? answer.json : (JSON.stringify(answer) ?? '');
  return { json: text.slice(0, Math.floor(text.length / 2)) };
}

const failedWith = (cause: unknown) => Effect.fail(new AttemptFailed(caught(cause)));

export function withTransportFaults(inner: Transport, pick: FaultPicker): Transport {
  return (call) => Effect.suspend((): ReturnType<Transport> => {
    const fault = pick(call);
    switch (fault.kind) {
      case 'pass':
        return inner(call);
      case 'network':
        return failedWith(new TypeError('Network request failed'));
      case 'hang':
        return Effect.never;
      case 'delay':
        return Effect.sleep(fault.ms).pipe(Effect.andThen(inner(call)));
      case 'status':
        return Effect.fail(new TransportRequestError(
          `${call.kind} ${call.path} failed with ${fault.status}`,
          fault.status,
          JSON.stringify({ status: fault.status, error: 'chaos' }),
        ));
      case 'transient':
        return failedWith(new Error('Your request could not be processed. Please try again later.'));
      case 'garbage':
        return Effect.succeed(fault.value);
      case 'truncate':
        return inner(call).pipe(Effect.map(truncated));
    }
  });
}
