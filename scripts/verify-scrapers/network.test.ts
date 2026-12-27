import https from 'node:https';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';

import { fetchPageText } from '../../convex/scrapers/lib/incompleteChain';
import { UNBLOCK_URL } from '../../convex/scrapers/lib/browserless';
import { attemptAsync, ScriptError } from '../effects/script-error';
import { refusalOf, replayTransport, withSourceNetwork, type SourceRequest, type SourceResponse, type Transport } from './network';

const answer = (text: string, status = 200): SourceResponse => ({ status, contentType: 'text/plain', body: new TextEncoder().encode(text) });

it.each([
  ['GET', 'https://disciplined-hare-790.convex.cloud/api/query'],
  ['POST', 'https://disciplined-hare-790.convex.cloud/api/mutation'],
  ['POST', 'https://utmost-retriever-826.convex.site/anything'],
  ['POST', 'https://api.onesignal.com/notifications'],
  ['PUT', 'https://usamasters.net/events'],
  ['DELETE', 'https://usamasters.net/events'],
])('refuses %s %s', (method, url) => {
  expect(refusalOf({ method, url })).toContain(url);
});

it('allows reads, and the one POST that only renders a page', () => {
  expect(refusalOf({ method: 'GET', url: 'https://usamasters.net/events' })).toBeNull();
  expect(refusalOf({ method: 'POST', url: UNBLOCK_URL })).toBeNull();
});

it('never sends a refused request', async () => {
  const sent: SourceRequest[] = [];
  const transport: Transport = (request) => {
    sent.push(request);
    return Effect.succeed(answer(''));
  };
  const network = await Effect.runPromise(withSourceNetwork(transport, (network) => attemptAsync(async () => {
    await expect(fetch('https://disciplined-hare-790.convex.cloud/api/mutation', { method: 'POST', body: '{}' })).rejects.toThrow('may not call Convex');
    await expect(fetch('https://api.onesignal.com/notifications', { method: 'POST', body: '{}' })).rejects.toThrow('may only read');
    return network;
  })));
  expect(sent).toEqual([]);
  expect(network.refused).toHaveLength(2);
  expect(network.exchanges).toEqual([]);
});

it('carries a request made with node:https, and records what it answered', async () => {
  const transport: Transport = ({ url }) => Effect.succeed(answer(`page at ${url}`));
  const { body, exchanges } = await Effect.runPromise(withSourceNetwork(transport, ({ exchanges }) => attemptAsync(async () => ({
    body: await fetchPageText('https://usamasters.net/events', { timeoutMs: 1_000 }),
    exchanges,
  }))));
  expect(body).toBe('page at https://usamasters.net/events');
  expect(exchanges.map(({ method, url }) => [method, url])).toEqual([['GET', 'https://usamasters.net/events']]);
});

it('puts the real network back', async () => {
  const [fetchBefore, requestBefore] = [globalThis.fetch, https.request];
  await Effect.runPromise(withSourceNetwork(replayTransport([]), () => Effect.void));
  expect(globalThis.fetch).toBe(fetchBefore);
  expect(https.request).toBe(requestBefore);
});

it('replays only what was recorded', async () => {
  const replay = replayTransport([{ method: 'GET', url: 'https://a.test/', body: null, response: answer('a') }]);
  await expect(Effect.runPromise(replay({ method: 'GET', url: 'https://a.test/', body: null, headers: {} }))).resolves.toEqual(answer('a'));
  await expect(Effect.runPromise(replay({ method: 'GET', url: 'https://b.test/', body: null, headers: {} }))).rejects.toThrow('not in the snapshot: GET https://b.test/');
});

it('restores both transports after a failed job and preserves the original fetch failure', async () => {
  const originals = [globalThis.fetch, https.request];
  const cause = new Error('source unreachable');
  const failure = new ScriptError({ message: cause.message, cause });
  const work = withSourceNetwork(() => Effect.fail(failure), ({ exchanges }) => Effect.gen(function* () {
    const result = yield* Effect.result(Effect.tryPromise(() => fetch('https://a.test/')));
    expect(result).toMatchObject({ _tag: 'Failure', failure: { cause } });
    expect(exchanges).toEqual([{ method: 'GET', url: 'https://a.test/', body: null, response: null, error: cause.message }]);
    return yield* failure;
  }));
  expect([globalThis.fetch, https.request]).toEqual(originals);
  await expect(Effect.runPromise(work)).rejects.toMatchObject({ message: cause.message });
  expect([globalThis.fetch, https.request]).toEqual(originals);
});

it('keeps a running action guarded until it finishes, even when interrupted or another job starts', async () => {
  const originals = [globalThis.fetch, https.request];
  const started = Deferred.makeUnsafe<void>();
  const finish = Deferred.makeUnsafe<void>();
  const first = Effect.runFork(withSourceNetwork(replayTransport([]), () => Effect.andThen(
    Deferred.succeed(started, undefined),
    Deferred.await(finish),
  )));
  await Effect.runPromise(Deferred.await(started));
  const during = globalThis.fetch;
  const second = jest.fn(() => Effect.void);
  const next = Effect.runPromise(withSourceNetwork(replayTransport([]), second));
  first.interruptUnsafe();
  try {
    await Promise.resolve();
    expect(during).not.toBe(originals[0]);
    expect(globalThis.fetch).toBe(during);
    expect(second).not.toHaveBeenCalled();
  } finally {
    await Effect.runPromise(Deferred.succeed(finish, undefined));
    await Effect.runPromise(Fiber.await(first));
    await next;
  }
  expect(second).toHaveBeenCalledTimes(1);
  expect([globalThis.fetch, https.request]).toEqual(originals);
});

it('watches every way the scrapers reach the network', () => {
  const root = join(__dirname, '../../convex');
  const importers = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts') && /from '(?:node:)?(?:https?|http2|net|tls|dgram|undici|axios)'/.test(readFileSync(join(root, file), 'utf8')))
    .sort();
  expect(importers).toEqual(['scrapers/lib/incompleteChain.ts']);
});
