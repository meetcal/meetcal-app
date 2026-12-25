import https from 'node:https';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { fetchPageText } from '../../convex/scrapers/lib/incompleteChain';
import { UNBLOCK_URL } from '../../convex/scrapers/lib/browserless';
import { installSourceNetwork, refusalOf, replayTransport, type SourceNetwork, type SourceRequest, type SourceResponse } from './network';

const answer = (text: string, status = 200): SourceResponse => ({ status, contentType: 'text/plain', body: new TextEncoder().encode(text) });

let network: SourceNetwork | undefined;
afterEach(() => {
  network?.restore();
  network = undefined;
});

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
  network = installSourceNetwork(async (request) => {
    sent.push(request);
    return answer('');
  });
  await expect(fetch('https://disciplined-hare-790.convex.cloud/api/mutation', { method: 'POST', body: '{}' })).rejects.toThrow('may not call Convex');
  await expect(fetch('https://api.onesignal.com/notifications', { method: 'POST', body: '{}' })).rejects.toThrow('may only read');
  expect(sent).toEqual([]);
  expect(network.refused).toHaveLength(2);
  expect(network.exchanges).toEqual([]);
});

it('carries a request made with node:https, and records what it answered', async () => {
  network = installSourceNetwork(async ({ url }) => answer(`page at ${url}`));
  const body = await fetchPageText('https://usamasters.net/events', { timeoutMs: 1_000 });
  expect(body).toBe('page at https://usamasters.net/events');
  expect(network.exchanges.map(({ method, url }) => [method, url])).toEqual([['GET', 'https://usamasters.net/events']]);
});

it('puts the real network back', () => {
  const [fetchBefore, requestBefore] = [globalThis.fetch, https.request];
  installSourceNetwork(async () => answer('')).restore();
  expect(globalThis.fetch).toBe(fetchBefore);
  expect(https.request).toBe(requestBefore);
});

it('replays only what was recorded', async () => {
  const replay = replayTransport([{ method: 'GET', url: 'https://a.test/', body: null, response: answer('a') }]);
  await expect(replay({ method: 'GET', url: 'https://a.test/', body: null, headers: {} })).resolves.toEqual(answer('a'));
  await expect(replay({ method: 'GET', url: 'https://b.test/', body: null, headers: {} })).rejects.toThrow('not in the snapshot: GET https://b.test/');
});

it('watches every way the scrapers reach the network', () => {
  const root = join(__dirname, '../../convex');
  const importers = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts') && /from '(?:node:)?(?:https?|http2|net|tls|dgram|undici|axios)'/.test(readFileSync(join(root, file), 'utf8')))
    .sort();
  expect(importers).toEqual(['scrapers/lib/incompleteChain.ts']);
});
