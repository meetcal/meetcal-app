import type { Revalidated } from '../../convex/lib/etag';
import { TransportRequestError, type ApiCall, type TestTransportOptions } from '@/lib/api/transport';
import { setApiTransportForTests, type SentCall } from '@/test-support/promised-transport';
import { itemAt } from '@/test-support/checked-access';
import { encodeAnswer, isClockCall } from '@/test-support/json-transport-stub';

type Responder = (call: SentCall) => unknown;

export function installTransport(
  respond: Responder,
  clock: Responder = () => Date.now(),
  options?: TestTransportOptions,
) {
  const transport = jest.fn(
    async (call: SentCall): Promise<unknown> => (isClockCall(call) ? clock(call) : respond(call)),
  );
  setApiTransportForTests(transport, options);
  const allCalls = (): ApiCall[] =>
    transport.mock.calls.map(([{ signal: _signal, onProgress: _onProgress, ...call }]) => call);
  const dataCalls = (): ApiCall[] => allCalls().filter((call) => !isClockCall(call));
  const clockCalls = (): ApiCall[] => allCalls().filter((call) => isClockCall(call));
  const lastCall = (): ApiCall => {
    const calls = dataCalls();
    if (calls.length === 0) throw new Error('no data call was made');
    return itemAt(calls, -1);
  };
  return { transport, dataCalls, clockCalls, lastCall };
}

export function answer(body: unknown, etag?: string): Responder {
  return (call) => encodeAnswer(call, body, etag);
}

export function apiFailure(status: number, data: Record<string, unknown> = { error: 'failed' }): TransportRequestError {
  return new TransportRequestError(`query failed with ${status}`, status, JSON.stringify({ status, ...data }));
}

export type Reply = Revalidated | { fail: number };

export function queueTransport(replies: Reply[]) {
  const fake = installTransport(() => {
    const reply = replies.shift();
    if (!reply) throw new Error('unexpected call');
    if ('fail' in reply) throw apiFailure(reply.fail);
    return reply;
  });
  return { ...fake, sentTag: (index: number) => itemAt(fake.dataCalls(), index).args.ifNoneMatch };
}
