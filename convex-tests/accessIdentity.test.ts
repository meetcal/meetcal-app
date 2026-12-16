import { clerkSession } from './clerkSession';
import { ConvexError } from 'convex/values';
import { checkPass, isMeetCalToken, requireUserId, setPremiumModeForTests } from '../convex/lib/access';
import { fakeDb } from './fakeDb';

const SITE = 'https://example.convex.site';
const A = 'user_a';

type Identity = Record<string, unknown> | null;

function ctxFor(identity: Identity, seed: Record<string, Record<string, unknown>[]> = {}) {
  const { db } = fakeDb(seed);
  return { db, auth: { getUserIdentity: async () => identity } } as never;
}

const meetcal = (subject: string) => ({ subject, issuer: SITE, tid: 't1', tokenIdentifier: `${SITE}|${subject}` });

function refusalOf(attempt: () => unknown): unknown {
  try {
    attempt();
  } catch (error) {
    if (error instanceof ConvexError) return error.data;
    throw error;
  }
  return 'ok';
}

async function asyncRefusalOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    return await promise;
  } catch (error) {
    if (error instanceof ConvexError) return error.data;
    throw error;
  }
}

let previousSite: string | undefined;

beforeEach(() => {
  previousSite = process.env.CONVEX_SITE_URL;
  process.env.CONVEX_SITE_URL = SITE;
});

afterEach(() => {
  if (previousSite === undefined) delete process.env.CONVEX_SITE_URL;
  else process.env.CONVEX_SITE_URL = previousSite;
  setPremiumModeForTests(null);
});

describe('a signed-in write', () => {
  it('belongs to the Clerk session’s subject', async () => {
    expect(await requireUserId(ctxFor(clerkSession(A)))).toBe(A);
  });

  it('is refused with 401 without a session, or with a MeetCal-issued token', async () => {
    expect(await asyncRefusalOf(requireUserId(ctxFor(null)))).toEqual({ status: 401, error: 'unauthorized' });
    expect(await asyncRefusalOf(requireUserId(ctxFor(meetcal(A))))).toEqual({ status: 401, error: 'unauthorized' });
  });

  it('is refused with 403 once the account is deleted, and only for that account', async () => {
    const seed = { deleted_users: [{ userId: A, deletedAt: 1 }] };
    expect(await asyncRefusalOf(requireUserId(ctxFor(clerkSession(A), seed)))).toEqual({ status: 403, error: 'account deleted' });
    expect(await requireUserId(ctxFor(clerkSession('user_b'), seed))).toBe('user_b');
  });
});

describe('a MeetCal-issued token', () => {
  it('is one only when its issuer is this deployment’s site', () => {
    expect(isMeetCalToken(meetcal(A) as never)).toBe(true);
    expect(isMeetCalToken(clerkSession(A) as never)).toBe(false);
  });

  it('is never recognized while the deployment has no site URL, even for an identity without an issuer', () => {
    delete process.env.CONVEX_SITE_URL;
    expect(isMeetCalToken({ subject: A, tokenIdentifier: `x|${A}` } as never)).toBe(false);
    expect(isMeetCalToken(meetcal(A) as never)).toBe(false);
  });
});

describe('a refused premium read', () => {
  const passes = { current: 'today', previous: null };

  it('says whether the pass was missing or stale', () => {
    setPremiumModeForTests('enforce');
    expect(refusalOf(() => checkPass('results:byNames', undefined, passes))).toEqual({ status: 401, error: 'access pass required' });
    expect(refusalOf(() => checkPass('results:byNames', 'last-week', passes))).toEqual({ status: 403, error: 'access pass expired' });
    expect(refusalOf(() => checkPass('results:byNames', 'today', passes))).toBe('ok');
  });

  it('is refused for the leaderboard even in log mode, which only logs the other reads', () => {
    setPremiumModeForTests('log');
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    try {
      expect(refusalOf(() => checkPass('results:leaderboard', undefined, passes))).toEqual({ status: 401, error: 'access pass required' });
      expect(refusalOf(() => checkPass('results:wsoElite', 'last-week', passes))).toEqual({ status: 403, error: 'access pass expired' });
      expect(refusalOf(() => checkPass('results:byNames', undefined, passes))).toBe('ok');
      expect(log).toHaveBeenCalledWith('[premium] results:byNames without a pass');
    } finally {
      log.mockRestore();
    }
  });
});

test('Clerk OAuth grants cannot authorize account operations', async () => {
  const identity = { ...clerkSession(A), client_id: 'connector', aud: 'https://www.meetcal.app/mcp' };
  expect(await asyncRefusalOf(requireUserId(ctxFor(identity)))).toMatchObject({ status: 401 });
});

test('an OAuth ID token without a Clerk session cannot authorize account operations', async () => {
  const identity = { subject: A, issuer: 'https://clerk.example.com', aud: 'connector' };
  expect(await asyncRefusalOf(requireUserId(ctxFor(identity)))).toMatchObject({ status: 401 });
});
