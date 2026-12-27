import * as Effect from 'effect/Effect';

import { convexTransport as convexAnswered, serverClockMs, TransportRequestError, type ApiCall } from './transport';
import { flushPromises } from '@/test-support/async';
import { convexTransport } from '@/test-support/promised-transport';

type StubResponse = { ok: boolean; status: number; text: () => Promise<string>; json: () => Promise<unknown> };

const realFetch = global.fetch;
let responses: StubResponse[] = [];

function respond(status: number, body: unknown): StubResponse {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return { ok: status >= 200 && status < 300, status, text: async () => text, json: async () => JSON.parse(text) };
}

const signedIn: ApiCall = {
  path: '/users/me/saved-sessions',
  fn: 'users:listSavedSessions',
  kind: 'query',
  args: {},
  token: 'token',
};

beforeEach(() => {
  responses = [];
  global.fetch = jest.fn(async () => {
    const next = responses.shift();
    if (!next) throw new Error('no stubbed response');
    return next as unknown as Response;
  }) as typeof fetch;
});

afterAll(() => {
  global.fetch = realFetch;
});

async function failure(call: ApiCall): Promise<unknown> {
  return convexTransport(call).then(
    () => {
      throw new Error('expected the call to fail');
    },
    (error: unknown) => error,
  );
}

describe('convexTransport (public calls over HTTP)', () => {
  const publicCall: ApiCall = { path: '/meets', fn: 'meets:list', kind: 'query', args: { now: 0, ifNoneMatch: undefined } };

  it('sends a public read as an HTTP query with no token and absent optional arguments left out', async () => {
    responses.push(respond(200, { status: 'success', value: { etag: '"v1"', json: '[]' } }));
    await expect(convexTransport(publicCall)).resolves.toEqual({ etag: '"v1"', json: '[]' });
    const [url, init] = (global.fetch as jest.Mock).mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/query$/);
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
    const body = JSON.parse(String(init.body)) as { path: string; args: Record<string, unknown>[] };
    expect(body.path).toBe('meets:list');
    expect(body.args[0]).toEqual({ now: 0 });
  });

  it('fails at once, as the network error, when there is no network', async () => {
    (global.fetch as jest.Mock).mockRejectedValueOnce(new TypeError('Network request failed'));
    await expect(convexTransport(publicCall)).rejects.toBeInstanceOf(TypeError);
  });

  it('does not treat a 401 on a call that sent no token as an expired sign-in', async () => {
    responses.push(respond(401, 'Unauthorized'));
    const error = await failure(publicCall);
    expect(error).not.toBeInstanceOf(TransportRequestError);
  });
});

describe('convexTransport (signed-in calls over HTTP)', () => {
  it('returns the value of a successful call, sending the token', async () => {
    responses.push(respond(200, { status: 'success', value: [{ id: 's1' }] }));
    await expect(convexTransport(signedIn)).resolves.toEqual([{ id: 's1' }]);
    const init = (global.fetch as jest.Mock).mock.calls[0][1] as RequestInit;
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer token');
  });

  it('turns a token Convex refuses (HTTP 401) into the 401 the app signs in again on', async () => {
    responses.push(respond(401, { code: 'InvalidAuthHeader', message: 'Token expired' }));
    const error = await failure(signedIn);
    expect(error).toBeInstanceOf(TransportRequestError);
    expect((error as TransportRequestError).status).toBe(401);
    expect((error as TransportRequestError).body).toContain('Token expired');
  });

  it('leaves a 4xx that is not Convex JSON, and Convex\'s 408 and 429, retryable', async () => {
    responses.push(respond(407, '<html>Proxy login</html>'));
    expect(await failure({ ...signedIn, kind: 'mutation' })).not.toBeInstanceOf(TransportRequestError);

    responses.push(respond(429, { code: 'RateLimited', message: 'Too many requests' }));
    expect(await failure({ ...signedIn, kind: 'mutation' })).not.toBeInstanceOf(TransportRequestError);

    responses.push(respond(408, { code: 'Timeout', message: 'Request timed out' }));
    expect(await failure({ ...signedIn, kind: 'mutation' })).not.toBeInstanceOf(TransportRequestError);
  });

  it('cancels the request of a caller that stops waiting', async () => {
    (global.fetch as jest.Mock).mockImplementationOnce(() => new Promise(() => {}));
    const waiting = Effect.runFork(convexAnswered(signedIn));
    await flushPromises();
    const init = (global.fetch as jest.Mock).mock.calls[0][1] as RequestInit;
    expect(init.signal?.aborted).toBe(false);
    waiting.interruptUnsafe();
    expect(init.signal?.aborted).toBe(true);
  });

  it('rejects a malformed function name before calling anything', async () => {
    await expect(convexTransport({ ...signedIn, fn: 'nocolon' })).rejects.toThrow('invalid Convex function name');
    expect(global.fetch).not.toHaveBeenCalled();
  });
});

describe('convexTransport (error messages)', () => {
  it('names the call and the status in the error it raises', async () => {
    responses.push(respond(403, 'Forbidden'));
    expect(((await failure(signedIn)) as Error).message).toBe('query /users/me/saved-sessions failed with 401');

    responses.push(respond(404, { code: 'FunctionNotFound', message: 'gone' }));
    expect(((await failure({ ...signedIn, kind: 'mutation' })) as Error).message).toBe('mutation /users/me/saved-sessions failed with 404');

    responses.push(respond(200, { status: 'error', errorMessage: 'not found', errorData: { status: 404 } }));
    expect(((await failure(signedIn)) as Error).message).toBe('query /users/me/saved-sessions failed with 404');

    responses.push(respond(200, { status: 'error', errorMessage: 'refused', errorData: { reason: 'no status' } }));
    const withoutStatus = (await failure(signedIn)) as TransportRequestError;
    expect(withoutStatus.status).toBe(400);
    expect(withoutStatus.body).toBe(JSON.stringify({ reason: 'no status' }));
  });

  it('does not log the function\'s log lines to the console', async () => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    const info = jest.spyOn(console, 'info').mockImplementation(() => {});
    responses.push(respond(200, { status: 'success', value: 1, logLines: ['[LOG] hello from the server'] }));
    try {
      await convexTransport(signedIn);
      expect(log).not.toHaveBeenCalled();
      expect(info).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
      info.mockRestore();
    }
  });
});

describe('convexTransport (download progress)', () => {
  const realXhr = global.XMLHttpRequest;
  const xhrUsed = new Error('sent over XMLHttpRequest');

  beforeEach(() => {
    global.XMLHttpRequest = jest.fn(() => {
      throw xhrUsed;
    }) as unknown as typeof XMLHttpRequest;
  });

  afterEach(() => {
    global.XMLHttpRequest = realXhr;
  });

  it('sends a call that reports progress over XMLHttpRequest', async () => {
    await expect(convexTransport({ ...signedIn, onProgress: () => {} })).rejects.toBe(xhrUsed);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('sends a call that reports no progress over fetch', async () => {
    responses.push(respond(200, { status: 'success', value: 1 }));
    await expect(convexTransport(signedIn)).resolves.toBe(1);
    expect(global.XMLHttpRequest).not.toHaveBeenCalled();
  });

  it('falls back to fetch where XMLHttpRequest does not exist', async () => {
    (global as { XMLHttpRequest?: unknown }).XMLHttpRequest = undefined;
    responses.push(respond(200, { status: 'success', value: 1 }));
    await expect(convexTransport({ ...signedIn, onProgress: () => {} })).resolves.toBe(1);
  });
});

describe('convexTransport (actions)', () => {
  it('sends an action as one', async () => {
    responses.push(respond(200, { status: 'success', value: { active: true } }));
    await expect(convexTransport({ path: '/users/me/entitlement', fn: 'entitlements:refresh', kind: 'action', args: {}, token: 'token' })).resolves.toEqual({
      active: true,
    });
    expect((global.fetch as jest.Mock).mock.calls[0][0]).toMatch(/\/api\/action$/);
  });
});

describe('convexTransport (the server clock)', () => {
  const clockCall: ApiCall = { path: '/clock', fn: 'system:ping', kind: 'clock', args: {} };

  function withDate(response: StubResponse, date: string | null): StubResponse {
    return { ...response, headers: { get: (name: string) => (name.toLowerCase() === 'date' ? date : null) } } as StubResponse;
  }

  it('reads the clock from the Date header of a cached query, not a mutation', async () => {
    responses.push(withDate(respond(200, { status: 'success', value: 1 }), 'Mon, 12 Oct 2026 11:12:00 GMT'));
    await expect(convexTransport(clockCall)).resolves.toBe(Date.UTC(2026, 9, 12, 11, 12, 0) + 500);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    const [url, init] = (global.fetch as jest.Mock).mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/query$/);
    expect(JSON.parse(String(init.body)).path).toBe('system:ping');
  });

  it('falls back to the clock mutation when the answer has no readable Date header', async () => {
    responses.push(withDate(respond(200, { status: 'success', value: 1 }), null));
    responses.push(respond(200, { status: 'success', value: 1_790_000_000_000 }));
    await expect(convexTransport(clockCall)).resolves.toBe(1_790_000_000_000);
    const [url, init] = (global.fetch as jest.Mock).mock.calls[1] as [string, RequestInit];
    expect(url).toMatch(/\/api\/mutation$/);
    expect(JSON.parse(String(init.body)).path).toBe('system:serverTime');
  });
});

describe('convexTransport (a clock answer with headers it cannot read)', () => {
  it('falls back to the clock mutation when the headers have no reader', async () => {
    responses.push({ ...respond(200, { status: 'success', value: 1 }), headers: {} } as StubResponse);
    responses.push(respond(200, { status: 'success', value: 1_790_000_000_000 }));
    await expect(convexTransport({ path: '/clock', fn: 'system:ping', kind: 'clock', args: {} })).resolves.toBe(1_790_000_000_000);
  });
});

describe('serverClockMs', () => {
  it.each([
    ['Jan', 0],
    ['Feb', 1],
    ['Mar', 2],
    ['Apr', 3],
    ['May', 4],
    ['Jun', 5],
    ['Jul', 6],
    ['Aug', 7],
    ['Sep', 8],
    ['Oct', 9],
    ['Nov', 10],
    ['Dec', 11],
  ])('reads %s as month %i', (month, index) => {
    expect(serverClockMs(`Fri, 10 ${month} 2026 08:30:15 GMT`)).toBe(Date.UTC(2026, index, 10, 8, 30, 15) + 500);
  });

  it('reads a header with surrounding whitespace', () => {
    expect(serverClockMs('  Thu, 01 Jan 2026 00:00:59 GMT\n')).toBe(Date.UTC(2026, 0, 1, 0, 0, 59) + 500);
  });

  it.each([null, '', 'x Thu, 01 Jan 2026 00:00:59 GMT', 'Thu, 01 Jan 2026 00:00:59 GMT x', '2026-10-12T11:12:00Z', 'Mon, 12 Oct 2026 11:12:00 PST', 'Mon, 12 Foo 2026 11:12:00 GMT'])(
    'is null for %p',
    (header) => {
      expect(serverClockMs(header)).toBeNull();
    },
  );
});
