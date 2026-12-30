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

type KnownAge = typeof import('./known-age');

async function launched(ageSaid: (age: KnownAge) => void = (age) => age.deviceAgeSettled()) {
  requests.length = 0;
  let app: typeof import('./posthog') | undefined;
  let age: KnownAge | undefined;
  jest.isolateModules(() => {
    app = jest.requireActual<typeof import('./posthog')>('./posthog');
    age = jest.requireActual<KnownAge>('./known-age');
  });
  if (!app || !age) throw new Error('posthog did not load');
  globalThis.fetch = recordingFetch;
  clients.push(app.posthog);
  age.signedInAccountIs(null);
  ageSaid(age);
  await promised(app.analyticsShared);
  await flushEffects();
  return Object.assign({}, app, { age });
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

describe('while the age is unknown or known to be under 18', () => {
  beforeEach(() => mockFiles.clear());

  it('holds every request until the store has answered, then sends an adult\'s', async () => {
    const app = await launched(() => {});
    app.posthog.capture('opened');
    const flushed = app.posthog.flush();
    await flushEffects();
    expect(requests).toEqual([]);
    app.age.deviceAgeKnown('adult');
    app.age.deviceAgeSettled();
    await flushed;
    expect(requests.length).toBeGreaterThan(0);
  });

  it.each(['under13', '13to17'] as const)('sends nothing for %s', async (group) => {
    const app = await launched((age) => {
      age.deviceAgeKnown(group);
      age.deviceAgeSettled();
    });
    app.posthog.capture('opened');
    await app.posthog.flush();
    expect(requests).toEqual([]);
  });

  it('discards activity from an unresolved account even if it signs out before flushing', async () => {
    const app = await launched();
    await app.posthog.flush();
    requests.length = 0;
    app.age.signedInAccountIs('ana');
    app.posthog.capture('pending');
    app.age.accountAgeConfirmed('ana', '13to17');
    app.age.signedInAccountIs(null);
    await app.posthog.flush();
    expect(requests).toEqual([]);
  });

  it('stops for an account another device said is a minor, and starts again when it leaves', async () => {
    const app = await launched();
    await app.posthog.flush();
    app.age.accountAgeKnown('ana', '13to17');
    requests.length = 0;
    app.posthog.capture('opened');
    app.age.signedInAccountIs(null);
    await app.posthog.flush();
    expect(requests).toEqual([]);
    app.posthog.capture('again');
    await app.posthog.flush();
    expect(requests.length).toBeGreaterThan(0);
  });
});
