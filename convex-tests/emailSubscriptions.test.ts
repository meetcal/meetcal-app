import { known } from '../convex/emailSubscriptions';
import { statusOf } from './support/errors';
import { handlerOf } from './support/fakeDb';
import { clerk } from './support/identity';

const schedule = jest.fn();
const ask = (email = 'ana@example.com', identity: unknown = clerk('user/ana'), minor: boolean | (() => boolean) = false) =>
  handlerOf<{ email: string }, { known: boolean }>(known)(
    { auth: { getUserIdentity: async () => identity }, runQuery: async () => typeof minor === 'function' ? minor() : minor, scheduler: { runAfter: schedule } },
    { email },
  );

const originalFetch = global.fetch;
const asked: string[] = [];
const answer = (status: number, body: unknown) => {
  global.fetch = (async (url: unknown) => {
    asked.push(String(url));
    return { ok: status < 300, status, json: async () => body };
  }) as never;
};

beforeEach(() => {
  asked.length = 0;
  schedule.mockClear();
  process.env.ONESIGNAL_APP_ID = 'app';
  process.env.ONESIGNAL_REST_API_KEY = 'key';
});
afterEach(() => {
  global.fetch = originalFetch;
  delete process.env.ONESIGNAL_APP_ID;
  delete process.env.ONESIGNAL_REST_API_KEY;
});

it("knows an email OneSignal holds for the caller, subscribed or not", async () => {
  answer(200, { subscriptions: [{ type: 'iOSPush', token: 'abc' }, { type: 'Email', token: 'Ana@Example.com', enabled: false }] });
  await expect(ask()).resolves.toEqual({ known: true });
  expect(asked).toEqual(['https://api.onesignal.com/apps/app/users/by/external_id/user%2Fana']);
});

it('does not know another address, or a user OneSignal has never seen', async () => {
  answer(200, { subscriptions: [{ type: 'Email', token: 'old@example.com' }] });
  await expect(ask()).resolves.toEqual({ known: false });
  expect(schedule).toHaveBeenCalledWith(expect.any(Number), expect.anything(), { userId: 'user/ana', attempt: 0 });
  answer(404, {});
  await expect(ask()).resolves.toEqual({ known: false });
});

it('blocks an addition if another device reported a minor during the lookup', async () => {
  answer(404, {});
  await expect(ask(undefined, undefined, () => asked.length > 0)).resolves.toEqual({ known: true });
  expect(schedule).not.toHaveBeenCalled();
});

it('fails instead of guessing when OneSignal refuses or answers something else', async () => {
  answer(500, {});
  await expect(ask()).rejects.toThrow('OneSignal user lookup failed (500)');
  answer(200, { identity: {} });
  await expect(ask()).rejects.toThrow('without subscriptions');
});

it('tells the app there is nothing to add for a minor, without asking OneSignal', async () => {
  answer(200, { subscriptions: [] });
  await expect(ask(undefined, undefined, true)).resolves.toEqual({ known: true });
  expect(asked).toEqual([]);
});

it('refuses a caller who is not signed in, and asks nothing', async () => {
  answer(200, { subscriptions: [] });
  expect(await statusOf(ask(undefined, null))).toBe(401);
  expect(asked).toEqual([]);
});
