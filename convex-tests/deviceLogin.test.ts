import { getFunctionName } from 'convex/server';
import { MAX_API_TOKENS_PER_USER, record } from '../convex/apiTokens';
import {
  approve,
  claim,
  create,
  collectWithToken,
  deny,
  describe as describeLogin,
  DEVICE_LOGIN_POLL_INTERVAL_S,
  DEVICE_LOGIN_TTL_MS,
  formatUserCode,
  normalizeUserCode,
  poll,
  start,
  USER_CODE_ALPHABET,
  USER_CODE_LENGTH,
  userCodeFrom,
} from '../convex/deviceLogin';
import { type SigningJwk } from '../convex/lib/jwt';
import { fakeMutationCtx, handlerOf } from './support/fakeDb';
import { itemAt } from '../convex/lib/json';
import { statusOf } from './support/errors';
import { clerk, SITE } from './support/identity';

const A = 'user_a';
type Db = ReturnType<typeof fakeMutationCtx>;

const as = (db: Db, identity: Record<string, unknown> | null) => ({ ...db.ctx, auth: { getUserIdentity: async () => identity } });

function actionCtx(db: Db, afterMutation: (name: string) => Promise<void> = async () => {}) {
  const handlers: Record<string, unknown> = {
    'deviceLogin:create': create,
    'deviceLogin:claim': claim,
    'deviceLogin:collectWithToken': collectWithToken,
    'apiTokens:record': record,
  };
  return {
    auth: { getUserIdentity: async () => null },
    runMutation: async (ref: unknown, args: unknown) => {
      const name = getFunctionName(ref as never);
      const answer = await handlerOf(handlers[name])(db.ctx, args);
      await afterMutation(name);
      return answer;
    },
  };
}

type Started = { deviceCode: string; userCode: string; verificationUrl: string; expiresAt: number; interval: number };
const startLogin = (db: Db, deviceName = 'meetcal CLI on box (linux)') => handlerOf<{ deviceName: string }, Started>(start)(actionCtx(db), { deviceName });
const pollLogin = (db: Db, deviceCode: string) => handlerOf<{ deviceCode: string }, Record<string, unknown>>(poll)(actionCtx(db), { deviceCode });

let previous: { key?: string; site?: string; url?: string };

beforeEach(async () => {
  previous = { key: process.env.MEETCAL_TOKEN_SIGNING_KEY, site: process.env.CONVEX_SITE_URL, url: process.env.DEVICE_LOGIN_URL };
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const key = { ...(await crypto.subtle.exportKey('jwk', pair.privateKey)), kid: 'k1' } as SigningJwk;
  process.env.MEETCAL_TOKEN_SIGNING_KEY = JSON.stringify(key);
  process.env.CONVEX_SITE_URL = SITE;
  delete process.env.DEVICE_LOGIN_URL;
  jest.useFakeTimers({ now: Date.UTC(2026, 9, 13, 12), doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
});

afterEach(() => {
  const restore = (name: string, value: string | undefined) => (value === undefined ? delete process.env[name] : (process.env[name] = value));
  restore('MEETCAL_TOKEN_SIGNING_KEY', previous.key);
  restore('CONVEX_SITE_URL', previous.site);
  restore('DEVICE_LOGIN_URL', previous.url);
  jest.useRealTimers();
});

describe('user codes', () => {
  it('are eight consonants, shown with a dash and read back however they are typed', () => {
    const code = userCodeFrom(new Uint8Array(32).map((_, i) => i * 7));
    expect(code).toMatch(new RegExp(`^[${USER_CODE_ALPHABET}]{${USER_CODE_LENGTH}}$`));
    expect(formatUserCode('WXZBCDFG')).toBe('WXZB-CDFG');
    expect(normalizeUserCode(' wxzb-cdfg ')).toBe('WXZBCDFG');
  });

  it('skip bytes that would bias the letters, and give up without enough bytes', () => {
    expect(userCodeFrom(new Uint8Array([255, 250, 240, ...Array(8).fill(0)]))).toBe('B'.repeat(8));
    expect(userCodeFrom(new Uint8Array(4))).toBeNull();
  });
});

describe('a device login', () => {
  it('goes from start, through approval on another device, to one token for the CLI', async () => {
    const db = fakeMutationCtx();
    const login = await startLogin(db);
    expect(login).toMatchObject({ verificationUrl: 'https://meetcal.app/link', interval: DEVICE_LOGIN_POLL_INTERVAL_S, expiresAt: Date.now() + DEVICE_LOGIN_TTL_MS });
    expect(login.userCode).toMatch(/^[A-Z]{4}-[A-Z]{4}$/);
    expect(JSON.stringify(db.rows('device_logins'))).not.toContain(login.deviceCode);

    expect(await pollLogin(db, login.deviceCode)).toEqual({ status: 'pending' });
    expect(await handlerOf(describeLogin)(as(db, clerk(A)), { userCode: login.userCode.toLowerCase() })).toEqual({
      deviceName: 'meetcal CLI on box (linux)',
      createdAt: Date.now(),
      expiresAt: login.expiresAt,
    });
    expect(await handlerOf(approve)(as(db, clerk(A)), { userCode: login.userCode })).toEqual({ ok: true });

    jest.advanceTimersByTime(DEVICE_LOGIN_POLL_INTERVAL_S * 1000);
    const approved = await pollLogin(db, login.deviceCode);
    expect(approved).toMatchObject({ status: 'approved', token: expect.any(String), tokenId: expect.any(String) });
    expect(db.rows('api_tokens')).toEqual([expect.objectContaining({ userId: A, client: 'cli', tokenId: approved.tokenId })]);
    jest.advanceTimersByTime(DEVICE_LOGIN_POLL_INTERVAL_S * 1000);
    expect(await pollLogin(db, login.deviceCode)).toEqual({ status: 'collected' });
    expect(db.rows('api_tokens')).toHaveLength(1);
    expect(await statusOf(handlerOf(deny)(as(db, clerk(A)), { userCode: login.userCode }))).toBe(404);
  });

  it('lets the approver change their mind until the CLI collects the token', async () => {
    const db = fakeMutationCtx();
    const { userCode, deviceCode } = await startLogin(db);
    await handlerOf(approve)(as(db, clerk(A)), { userCode });
    expect(await statusOf(handlerOf(deny)(as(db, clerk('user_b')), { userCode }))).toBe(404);
    expect(await handlerOf(deny)(as(db, clerk(A)), { userCode })).toEqual({ ok: true });
    expect(await pollLogin(db, deviceCode)).toEqual({ status: 'denied' });
    expect(db.rows('api_tokens')).toEqual([]);
  });

  it('is approved by the first user only', async () => {
    const db = fakeMutationCtx();
    const { userCode } = await startLogin(db);
    await handlerOf(approve)(as(db, clerk(A)), { userCode });
    expect(await statusOf(handlerOf(approve)(as(db, clerk('user_b')), { userCode }))).toBe(404);
    expect(db.rows('device_logins')).toEqual([expect.objectContaining({ approvedBy: A })]);
  });

  it('does not start when this deployment cannot sign tokens, so nobody approves for nothing', async () => {
    delete process.env.MEETCAL_TOKEN_SIGNING_KEY;
    const db = fakeMutationCtx();
    expect(await statusOf(startLogin(db))).toBe(503);
    expect(db.rows('device_logins')).toEqual([]);
  });

  it('keeps refusing a poll whose token cannot be minted (a deleted account), never calling it collected', async () => {
    const db = fakeMutationCtx();
    const { userCode, deviceCode } = await startLogin(db);
    await handlerOf(approve)(as(db, clerk(A)), { userCode });
    await db.ctx.db.insert('deleted_users', { userId: A, deletedAt: 1 });
    expect(await statusOf(pollLogin(db, deviceCode))).toBe(403);
    jest.advanceTimersByTime(DEVICE_LOGIN_POLL_INTERVAL_S * 1000);
    expect(await statusOf(pollLogin(db, deviceCode))).toBe(403);
    expect(db.rows('api_tokens')).toEqual([]);
  });

  it('hands the token over on the next poll when minting failed once (#567)', async () => {
    const db = fakeMutationCtx();
    const { userCode, deviceCode } = await startLogin(db);
    await handlerOf(approve)(as(db, clerk(A)), { userCode });
    const key = process.env.MEETCAL_TOKEN_SIGNING_KEY;
    delete process.env.MEETCAL_TOKEN_SIGNING_KEY;
    const logged = jest.spyOn(console, 'error').mockImplementation(() => {});
    expect(await statusOf(pollLogin(db, deviceCode))).toBe(503);
    logged.mockRestore();
    expect(db.rows('device_logins')).toEqual([expect.objectContaining({ status: 'approved' })]);
    process.env.MEETCAL_TOKEN_SIGNING_KEY = key;
    jest.advanceTimersByTime(DEVICE_LOGIN_POLL_INTERVAL_S * 1000);
    expect(await pollLogin(db, deviceCode)).toMatchObject({ status: 'approved', token: expect.any(String) });
    expect(await pollLogin(db, deviceCode)).toEqual({ status: 'collected' });
  });

  it('gives no token when the approver denies the login while its token is being made, and costs them no token they hold (#567)', async () => {
    const db = fakeMutationCtx();
    for (let held = 0; held < MAX_API_TOKENS_PER_USER; held += 1) {
      await db.ctx.db.insert('api_tokens', { tokenId: `held-${held}`, userId: A, client: 'cli', createdAt: held, expiresAt: Date.now() + 1000 });
    }
    const { userCode, deviceCode } = await startLogin(db);
    await handlerOf(approve)(as(db, clerk(A)), { userCode });
    const denyOnceThePollSawTheApproval = async (name: string) => {
      if (name === 'deviceLogin:claim') await handlerOf(deny)(as(db, clerk(A)), { userCode });
    };
    const answer = await handlerOf<{ deviceCode: string }, Record<string, unknown>>(poll)(actionCtx(db, denyOnceThePollSawTheApproval), { deviceCode });
    expect(answer).toEqual({ status: 'denied' });
    expect(db.rows('api_tokens').map((row) => row.tokenId)).toEqual(Array.from({ length: MAX_API_TOKENS_PER_USER }, (_, held) => `held-${held}`));
    expect(db.rows('device_logins')).toEqual([]);
  });

  it('records no token row when signing fails, however often the CLI polls (#567)', async () => {
    const db = fakeMutationCtx();
    const { userCode, deviceCode } = await startLogin(db);
    await handlerOf(approve)(as(db, clerk(A)), { userCode });
    const key = JSON.parse(process.env.MEETCAL_TOKEN_SIGNING_KEY!) as Record<string, string>;
    process.env.MEETCAL_TOKEN_SIGNING_KEY = JSON.stringify({ ...key, d: 'not-a-private-scalar' });
    await expect(pollLogin(db, deviceCode)).rejects.toThrow();
    await expect(pollLogin(db, deviceCode)).rejects.toThrow();
    expect(db.rows('api_tokens')).toEqual([]);
    expect(db.rows('device_logins')).toEqual([expect.objectContaining({ status: 'approved' })]);
  });

  it('tells a CLI that polls too often to slow down', async () => {
    const db = fakeMutationCtx();
    const { deviceCode } = await startLogin(db);
    expect(await pollLogin(db, deviceCode)).toEqual({ status: 'pending' });
    jest.advanceTimersByTime(1000);
    expect(await pollLogin(db, deviceCode)).toEqual({ status: 'slow_down' });
    jest.advanceTimersByTime(DEVICE_LOGIN_POLL_INTERVAL_S * 1000);
    expect(await pollLogin(db, deviceCode)).toEqual({ status: 'pending' });
  });

  it('tells the CLI when the user denies it, and when the code expires', async () => {
    const db = fakeMutationCtx();
    const denied = await startLogin(db);
    expect(await handlerOf(deny)(as(db, clerk(A)), { userCode: denied.userCode })).toEqual({ ok: true });
    expect(await pollLogin(db, denied.deviceCode)).toEqual({ status: 'denied' });

    const late = await startLogin(db);
    jest.advanceTimersByTime(DEVICE_LOGIN_TTL_MS);
    expect(await statusOf(handlerOf(approve)(as(db, clerk(A)), { userCode: late.userCode }))).toBe(404);
    expect(await handlerOf(describeLogin)(as(db, clerk(A)), { userCode: late.userCode })).toBeNull();
    expect(await pollLogin(db, late.deviceCode)).toEqual({ status: 'expired' });
    expect(await pollLogin(db, 'never-issued')).toEqual({ status: 'expired' });
  });

  it('is approved only with a Clerk session: not anonymously, not with a MeetCal-issued token, not for a deleted account', async () => {
    const db = fakeMutationCtx({ deleted_users: [{ userId: 'user_gone', deletedAt: 1 }] });
    const { userCode } = await startLogin(db);
    expect(await statusOf(handlerOf(approve)(as(db, null), { userCode }))).toBe(401);
    expect(await statusOf(handlerOf(approve)(as(db, { subject: A, issuer: SITE, tid: 't1' }), { userCode }))).toBe(401);
    expect(await statusOf(handlerOf(describeLogin)(as(db, null), { userCode }))).toBe(401);
    expect(await statusOf(handlerOf(approve)(as(db, clerk('user_gone')), { userCode }))).toBe(403);
    expect(db.rows('device_logins')).toEqual([expect.objectContaining({ status: 'pending' })]);
  });

  it('needs a device name, and keeps a long one short', async () => {
    const db = fakeMutationCtx();
    expect(await statusOf(startLogin(db, '   '))).toBe(400);
    await startLogin(db, 'x'.repeat(200));
    expect(itemAt(db.rows('device_logins'), 0).deviceName).toHaveLength(64);
  });

  it('prunes expired logins, with no cap anyone could fill to block everyone', async () => {
    const now = Date.now();
    const expired = Array.from({ length: 3 }, (_, i) => ({ deviceCodeHash: `old${i}`, userCode: `OLDCODE${i}`, deviceName: 'x', status: 'pending', createdAt: 0, expiresAt: now - 1 }));
    const db = fakeMutationCtx({ device_logins: expired });
    await startLogin(db);
    expect(db.rows('device_logins')).toHaveLength(1);

    const open = Array.from({ length: 2000 }, (_, i) => ({ deviceCodeHash: `h${i}`, userCode: `CODE${i}`, deviceName: 'x', status: 'pending', createdAt: now, expiresAt: now + 1000 }));
    expect(await statusOf(startLogin(fakeMutationCtx({ device_logins: open })))).toBe('ok');
  });

  it('draws again when the user code is taken by a login in progress, not by an expired one', async () => {
    const put = handlerOf<Record<string, unknown>, boolean>(create);
    const now = Date.now();
    const db = fakeMutationCtx({
      device_logins: [{ deviceCodeHash: 'old', userCode: 'BBBBBBBB', deviceName: 'x', status: 'pending', createdAt: 0, expiresAt: now + 1000 }],
    });
    expect(await put(db.ctx, { deviceCodeHash: 'new', userCode: 'BBBBBBBB', deviceName: 'y', now })).toBe(false);
    expect(await put(db.ctx, { deviceCodeHash: 'new', userCode: 'BBBBBBBB', deviceName: 'y', now: now + 1000 })).toBe(true);
  });

  it('points the user at DEVICE_LOGIN_URL where it is set (dev)', async () => {
    process.env.DEVICE_LOGIN_URL = 'http://localhost:4173/link';
    expect((await startLogin(fakeMutationCtx())).verificationUrl).toBe('http://localhost:4173/link');
  });

  it('draws another code when one is taken, gives up after five, and stops at once when a login cannot be stored', async () => {
    const starting = (create: () => Promise<unknown>) => {
      const runMutation = jest.fn((_ref: unknown, _args: { userCode: string }) => create());
      return { runMutation, answer: handlerOf<{ deviceName: string }, Started>(start)({ runMutation }, { deviceName: 'box' }) };
    };
    const taken = [false, true];
    const second = starting(async () => taken.shift());
    const { userCode } = await second.answer;
    expect(second.runMutation.mock.calls.map(([, args]) => formatUserCode(args.userCode)).indexOf(userCode)).toBe(1);
    const allTaken = starting(async () => false);
    expect(await statusOf(allTaken.answer)).toBe(503);
    expect(allTaken.runMutation).toHaveBeenCalledTimes(5);
    const busy = new Error('too many writes');
    const failing = starting(async () => Promise.reject(busy));
    await expect(failing.answer).rejects.toBe(busy);
    expect(failing.runMutation).toHaveBeenCalledTimes(1);
  });

  it('rejects a poll it could not look up, instead of calling it pending', async () => {
    const busy = new Error('too many reads');
    await expect(handlerOf(poll)({ runMutation: async () => Promise.reject(busy) }, { deviceCode: 'code' })).rejects.toBe(busy);
  });
});
