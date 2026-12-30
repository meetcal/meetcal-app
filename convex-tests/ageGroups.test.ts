import { isMinor, mine, record } from '../convex/ageGroups';
import { stopMarketingEmail } from '../convex/minorEmail';
import { statusOf } from './support/errors';
import { fakeMutationCtx, handlerOf } from './support/fakeDb';
import { clerk } from './support/identity';

type Group = 'under13' | '13to17' | 'adult';

function world(groups: Record<string, Group> = {}) {
  const fake = fakeMutationCtx({ age_groups: Object.entries(groups).map(([userId, group]) => ({ userId, group })) });
  const as = (userId: string | null) => ({ ...fake.ctx, auth: { getUserIdentity: async () => (userId === null ? null : clerk(userId)) } });
  return {
    ...fake,
    group: (userId: string | null) => handlerOf(mine)(as(userId), {}),
    recorded: (userId: string | null, group: Group) => handlerOf(record)(as(userId), { group }),
    held: () => fake.rows('age_groups').map(({ userId, group }) => [userId, group]),
  };
}

describe('the age group on an account', () => {
  it('is nothing until a store says the person is a minor, and only the caller reads their own', async () => {
    const { group, recorded } = world({ bo: 'under13' });
    await expect(group('ana')).resolves.toEqual({ group: null });
    await expect(recorded('ana', '13to17')).resolves.toEqual({ group: '13to17' });
    await expect(group('ana')).resolves.toEqual({ group: '13to17' });
    await expect(group('bo')).resolves.toEqual({ group: 'under13' });
  });

  it('keeps no row for an adult', async () => {
    const { recorded, held } = world({ ana: '13to17', bo: 'under13' });
    await expect(recorded('ana', 'adult')).resolves.toEqual({ group: null });
    await expect(recorded('cy', 'adult')).resolves.toEqual({ group: null });
    expect(held()).toEqual([['bo', 'under13']]);
  });

  it('follows a birthday in the one row it holds, and stops marketing email once', async () => {
    const { recorded, held, scheduled } = world();
    await recorded('ana', 'under13');
    await recorded('ana', '13to17');
    expect(held()).toEqual([['ana', '13to17']]);
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0]).toMatchObject({ args: { userId: 'ana', attempt: 0 } });
  });

  it('refuses a caller who is not signed in', async () => {
    const { group, recorded, held } = world();
    expect(await statusOf(group(null))).toBe(401);
    expect(await statusOf(recorded(null, 'under13'))).toBe(401);
    expect(held()).toEqual([]);
  });

  it('tells the server who is a minor', async () => {
    const { ctx } = world({ ana: '13to17' });
    await expect(handlerOf(isMinor)(ctx, { userId: 'ana' })).resolves.toBe(true);
    await expect(handlerOf(isMinor)(ctx, { userId: 'bo' })).resolves.toBe(false);
  });
});

describe('stopping marketing email', () => {
  const originalFetch = global.fetch;
  const sent: { url: string; method: string; body: unknown }[] = [];
  const oneSignal = (lookup: { status: number; body: unknown }, patchStatus = 200) => {
    global.fetch = (async (url: unknown, init: { method?: string; body?: string } = {}) => {
      const method = init.method ?? 'GET';
      sent.push({ url: String(url), method, body: init.body === undefined ? undefined : JSON.parse(init.body) });
      const status = method === 'GET' ? lookup.status : patchStatus;
      return { ok: status < 300, status, json: async () => lookup.body };
    }) as never;
  };
  const patches = () => sent.filter(({ method }) => method === 'PATCH');
  const stop = async (minor = true) => {
    const retries: unknown[] = [];
    const ctx = { runQuery: async () => minor, scheduler: { runAfter: async (_delay: number, _fn: unknown, args: unknown) => void retries.push(args) } };
    await handlerOf(stopMarketingEmail)(ctx, { userId: 'user/ana', attempt: 0 });
    return retries;
  };

  beforeEach(() => {
    sent.length = 0;
    process.env.ONESIGNAL_APP_ID = 'app';
    process.env.ONESIGNAL_REST_API_KEY = 'key';
  });
  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
    delete process.env.ONESIGNAL_APP_ID;
    delete process.env.ONESIGNAL_REST_API_KEY;
  });

  it('unsubscribes each subscribed email and leaves push alone', async () => {
    oneSignal({
      status: 200,
      body: {
        subscriptions: [
          { id: 'push', type: 'iOSPush', token: 'abc', enabled: true },
          { id: 'mail', type: 'Email', token: 'ana@example.com', enabled: true },
          { id: 'old', type: 'Email', token: 'old@example.com', enabled: false },
        ],
      },
    });
    await expect(stop()).resolves.toEqual([]);
    expect(patches()).toEqual([
      {
        url: 'https://api.onesignal.com/apps/app/subscriptions/mail',
        method: 'PATCH',
        body: { subscription: { type: 'Email', token: 'ana@example.com', enabled: false } },
      },
    ]);
  });

  it('tries the remaining addresses before retrying a failed unsubscribe', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    oneSignal({
      status: 200,
      body: {
        subscriptions: [
          { type: 'Email', token: 'old@example.com', enabled: true },
          { id: 'current', type: 'Email', token: 'ana@example.com', enabled: true },
        ],
      },
    });
    await expect(stop()).resolves.toEqual([{ userId: 'user/ana', attempt: 1 }]);
    expect(patches().map(({ url }) => url)).toEqual(['https://api.onesignal.com/apps/app/subscriptions/current']);
  });

  it('does nothing for a user OneSignal has never seen, or one who is no longer a minor', async () => {
    oneSignal({ status: 404, body: {} });
    await expect(stop()).resolves.toEqual([]);
    expect(patches()).toEqual([]);
    sent.length = 0;
    await expect(stop(false)).resolves.toEqual([]);
    expect(sent).toEqual([]);
  });

  it.each([
    ['the lookup', { status: 500, body: {} }, 200],
    ['the change', { status: 200, body: { subscriptions: [{ id: 'mail', type: 'Email', token: 'ana@example.com', enabled: true }] } }, 500],
  ])('tries again later when OneSignal refuses %s', async (_step, lookup, patchStatus) => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    oneSignal(lookup, patchStatus);
    await expect(stop()).resolves.toEqual([{ userId: 'user/ana', attempt: 1 }]);
  });
});
