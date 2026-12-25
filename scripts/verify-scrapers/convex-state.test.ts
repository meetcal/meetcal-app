import * as Effect from 'effect/Effect';

import { deploymentOf, readTables } from './convex-state';

const DEV = 'dev:some-animal-123|secret';
const PROD = 'prod:other-animal-456|secret';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const answering = (...answers: unknown[]) => {
  const requests: { url: string; body: Record<string, unknown> }[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    requests.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> });
    return { json: async () => answers.shift() };
  }) as unknown as typeof fetch;
  return requests;
};

it('reads dev unless production is asked for', () => {
  const env = { DEV_CONVEX_DEPLOY_KEY: DEV, PROD_CONVEX_DEPLOY_KEY: PROD };
  expect(deploymentOf(false, env)).toMatchObject({ name: 'some-animal-123', production: false, url: 'https://some-animal-123.convex.cloud' });
  expect(deploymentOf(true, env)).toMatchObject({ name: 'other-animal-456', production: true });
});

it('refuses a missing key, a malformed one, and a production key under the dev name, without printing it', () => {
  expect(() => deploymentOf(true, {})).toThrow('PROD_CONVEX_DEPLOY_KEY is not set');
  expect(() => deploymentOf(false, { DEV_CONVEX_DEPLOY_KEY: 'secret' })).toThrow(/^DEV_CONVEX_DEPLOY_KEY is not a deploy key of the form [^s]*<deployment>\|<secret>$/);
  expect(() => deploymentOf(false, { DEV_CONVEX_DEPLOY_KEY: PROD })).toThrow('DEV_CONVEX_DEPLOY_KEY is a prod key');
});

it('reads every page of a table through the query endpoint, which cannot run a mutation', async () => {
  const page = (rows: unknown[], isDone: boolean) => ({ status: 'success', value: { page: rows, isDone, continueCursor: 'next' } });
  const requests = answering(page([{ _id: 'a' }], false), page([{ _id: 'b' }], true), page([], true));
  const read = await Effect.runPromise(readTables(deploymentOf(false, { DEV_CONVEX_DEPLOY_KEY: DEV }), ['meets', 'standards']));
  expect(read).toEqual({ meets: [{ _id: 'a' }, { _id: 'b' }], standards: [] });
  expect(new Set(requests.map(({ url }) => url))).toEqual(new Set(['https://some-animal-123.convex.cloud/api/query']));
  expect(new Set(requests.map(({ body }) => body.path))).toEqual(new Set(['_system/cli/tableData']));
});

it('fails with the answer when Convex refuses the read', async () => {
  answering({ status: 'error', errorMessage: 'bad key' });
  await expect(Effect.runPromise(readTables(deploymentOf(false, { DEV_CONVEX_DEPLOY_KEY: DEV }), ['meets']))).rejects.toThrow(/Convex refused to read meets.*bad key/);
});
