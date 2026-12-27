import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';

import { withTransportFaults, type TransportFault } from '@/lib/api/chaos-transport';
import type { ApiCall } from '@/lib/api/transport';
import { answering, type PromisedTransport } from '@/test-support/promised-transport';
import { flushPromises } from '@/test-support/async';
import { promising } from '@/test-support/promising';

const call: ApiCall = { path: '/meets', fn: 'meets:list', kind: 'query', args: {} };
const inner: PromisedTransport = async () => ({ json: '{"meets":[1,2,3]}' });

function faulty(fault: TransportFault, answer: PromisedTransport = inner) {
  return promising(withTransportFaults(answering(answer), () => fault));
}

describe('withTransportFaults', () => {
  it('cuts the JSON text short', async () => {
    await expect(faulty({ kind: 'truncate' })(call)).resolves.toEqual({ json: '{"meets"' });
  });

  it('cuts a value answer as JSON text', async () => {
    await expect(faulty({ kind: 'truncate' }, async () => ({ a: 1 }))(call)).resolves.toEqual({ json: '{"a' });
  });

  it('hangs until the caller stops waiting', async () => {
    const hung = Effect.runFork(withTransportFaults(answering(inner), () => ({ kind: 'hang' }))(call));
    await flushPromises();
    expect(hung.pollUnsafe()).toBeUndefined();
    const exit = await Effect.runPromise(Fiber.interrupt(hung).pipe(Effect.andThen(Fiber.await(hung))));
    expect(Exit.hasInterrupts(exit)).toBe(true);
  });

  it('answers late, and never asks once the caller stopped waiting', async () => {
    jest.useFakeTimers();
    try {
      const late = faulty({ kind: 'delay', ms: 5_000 })(call);
      await jest.advanceTimersByTimeAsync(5_000);
      await expect(late).resolves.toEqual({ json: '{"meets":[1,2,3]}' });

      const asked = jest.fn(inner);
      const stopped = Effect.runFork(withTransportFaults(answering(asked), () => ({ kind: 'delay', ms: 5_000 }))(call));
      stopped.interruptUnsafe();
      await jest.advanceTimersByTimeAsync(5_000);
      expect(asked).not.toHaveBeenCalled();
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });
});
