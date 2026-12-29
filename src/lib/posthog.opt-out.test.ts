import { promised } from '@/test-support/promising';
import { flushEffects } from '@/test-support/async';

const mockFiles = new Map<string, string>();
jest.mock('expo-constants', () => ({ __esModule: true, default: { expoConfig: { version: '1.0.0' } } }));
function mockFile(_folder: string, name: string) {
  return {
    text: async () => {
      const text = mockFiles.get(name);
      if (text === undefined) throw new Error('no such file');
      return text;
    },
    write: (text: string) => void mockFiles.set(name, text),
  };
}
jest.mock('expo-file-system', () => ({ File: mockFile, Paths: { document: 'documents' } }));

const clients: { shutdown: () => Promise<void> }[] = [];
const requests: string[] = [];
const originalKey = process.env.EXPO_PUBLIC_POSTHOG_API_KEY;
const originalFetch = globalThis.fetch;

const recordingFetch = (async (url: unknown) => {
  requests.push(String(url));
  return new Response('{}', { status: 200 });
}) as typeof fetch;

async function launched() {
  requests.length = 0;
  let app: typeof import('./posthog') | undefined;
  jest.isolateModules(() => {
    app = jest.requireActual<typeof import('./posthog')>('./posthog');
  });
  if (!app) throw new Error('posthog did not load');
  globalThis.fetch = recordingFetch;
  clients.push(app.posthog);
  await promised(app.analyticsShared);
  await flushEffects();
  return app;
}

const COLD_TRANSFORM_MS = 60_000;

beforeAll(async () => {
  process.env.EXPO_PUBLIC_POSTHOG_API_KEY = 'phc_test';
  await launched();
  mockFiles.clear();
}, COLD_TRANSFORM_MS);
afterAll(async () => {
  for (const client of clients) await client.shutdown();
  process.env.EXPO_PUBLIC_POSTHOG_API_KEY = originalKey;
  globalThis.fetch = originalFetch;
});

it('sends nothing at all after an opt-out, on this launch or the next, until analytics are allowed again', async () => {
  const first = await launched();
  first.posthog.capture('before');
  await first.posthog.flush();
  expect(requests.length).toBeGreaterThan(0);

  await expect(promised(first.analyticsSharingChanged(false))).resolves.toBe(false);
  requests.length = 0;
  first.posthog.capture('after');
  await first.posthog.flush();
  expect(requests).toEqual([]);

  const second = await launched();
  await expect(promised(second.analyticsShared)).resolves.toBe(false);
  await promised(second.capturedOnceReady('opened'));
  await second.posthog.flush();
  expect(requests).toEqual([]);

  await expect(promised(second.analyticsSharingChanged(true))).resolves.toBe(true);
  second.posthog.capture('again');
  await second.posthog.flush();
  expect(requests.length).toBeGreaterThan(0);

  await expect(promised((await launched()).analyticsShared)).resolves.toBe(true);
});
