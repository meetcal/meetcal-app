import http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import { expect, it } from 'vitest';

import { liveTransport } from '../../scripts/verify-scrapers/network';

it('closes the live connection when a request is given up', async () => {
  const closed = Deferred.makeUnsafe<string>();
  const server = http.createServer((request) => {
    request.socket.once('close', () => Effect.runSync(Deferred.succeed(closed, 'closed')));
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const { port } = server.address() as AddressInfo;
  try {
    const request = liveTransport({ method: 'GET', url: `http://127.0.0.1:${port}/`, body: null, headers: {} });
    await expect(Effect.runPromise(request.pipe(Effect.timeout(100)))).rejects.toMatchObject({ _tag: 'TimeoutError' });
    await expect(Effect.runPromise(Deferred.await(closed).pipe(Effect.timeout(1_000)))).resolves.toBe('closed');
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
