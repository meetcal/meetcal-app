import { isRecord } from '@/lib/is-record';
import type { ApiCall, Transport } from '@/lib/api/transport';
import { TransportRequestError } from '@/lib/api/transport-error';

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

function abortError(): Error {
  const error = new Error('Aborted');
  error.name = 'AbortError';
  return error;
}

function wait(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const onAbort = () => {
      if (timer !== undefined) clearTimeout(timer);
      reject(abortError());
    };
    const timer = Number.isFinite(ms)
      ? setTimeout(() => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        }, ms)
      : undefined;
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function truncated(answer: unknown): { json: string } {
  const text =
    isRecord(answer) && typeof answer.json === 'string' ? answer.json : (JSON.stringify(answer) ?? '');
  return { json: text.slice(0, Math.floor(text.length / 2)) };
}

export function withTransportFaults(inner: Transport, pick: FaultPicker): Transport {
  return async (call) => {
    const fault = pick(call);
    switch (fault.kind) {
      case 'pass':
        return inner(call);
      case 'network':
        throw new TypeError('Network request failed');
      case 'hang':
        await wait(Number.POSITIVE_INFINITY, call.signal);
        throw abortError();
      case 'delay':
        await wait(fault.ms, call.signal);
        return inner(call);
      case 'status':
        throw new TransportRequestError(
          `${call.kind} ${call.path} failed with ${fault.status}`,
          fault.status,
          JSON.stringify({ status: fault.status, error: 'chaos' }),
        );
      case 'transient':
        throw new Error('Your request could not be processed. Please try again later.');
      case 'garbage':
        return fault.value;
      case 'truncate':
        return truncated(await inner(call));
    }
  };
}
