import * as Effect from 'effect/Effect';
import { request } from 'node:https';
import { EventEmitter } from 'node:events';
import { fetchBytes, fetchJson, fetchPdf, fetchText, HttpStatusError, postJson, requested, TRANSIENT_RETRY, type RequestOptions } from '../../convex/scrapers/lib/http';
import { fetchPageText } from '../../convex/scrapers/lib/incompleteChain';

jest.mock('node:https', () => ({ ...jest.requireActual('node:https'), request: jest.fn() }));

const URL_ASKED = 'https://example.org/records';
const QUERY = { query: 'records' };
const PDF = new TextEncoder().encode('%PDF-1.7');

const fetchMock = jest.spyOn(globalThis, 'fetch');
const coded = (code: string) => Object.assign(new Error(code), { code });
const socketFailure = (code: string) => new TypeError('fetch failed', { cause: coded(code) });
const timeout = () => Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });

const helpers = [
  { name: 'fetchText', method: 'GET', run: (options?: RequestOptions) => fetchText(URL_ASKED, options), body: () => new Response('<h2>Records</h2>'), ok: '<h2>Records</h2>' },
  { name: 'fetchBytes', method: 'GET', run: (options?: RequestOptions) => fetchBytes(URL_ASKED, options), body: () => new Response(PDF), ok: PDF },
  { name: 'fetchPdf', method: 'GET', run: (options?: RequestOptions) => fetchPdf(URL_ASKED, options), body: () => new Response(PDF), ok: PDF },
  { name: 'fetchJson', method: 'GET', run: (options?: RequestOptions) => fetchJson(URL_ASKED, options), body: () => Response.json({ items: [] }), ok: { items: [] } },
  { name: 'postJson', method: 'POST', run: (options?: RequestOptions) => postJson(URL_ASKED, QUERY, options), body: () => Response.json({ items: [] }), ok: { items: [] } },
] as const;

beforeEach(() => {
  fetchMock.mockReset();
  jest.useFakeTimers();
});
afterEach(() => jest.useRealTimers());
afterAll(() => fetchMock.mockRestore());

describe.each(helpers)('$name', ({ method, run, body, ok }) => {
  it('recovers after a connection reset and a connect timeout, 1 and then 2 seconds apart', async () => {
    fetchMock.mockRejectedValueOnce(socketFailure('ECONNRESET')).mockRejectedValueOnce(socketFailure('UND_ERR_CONNECT_TIMEOUT')).mockResolvedValueOnce(body());
    const result = run();
    await jest.advanceTimersByTimeAsync(999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(1_999);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toEqual(ok);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock).toHaveBeenLastCalledWith(URL_ASKED, expect.objectContaining({ method }));
  });

  it.each([429, 500, 503])('recovers from a %i', async (status) => {
    fetchMock.mockResolvedValueOnce(new Response('', { status })).mockResolvedValueOnce(body());
    const result = run();
    await jest.runAllTimersAsync();
    await expect(result).resolves.toEqual(ok);
  });

  it('gives up after three throttled answers, naming the request and the status', async () => {
    fetchMock.mockImplementation(async () => new Response('', { status: 429 }));
    const result = expect(run()).rejects.toMatchObject({
      message: `${method} ${URL_ASKED} failed after 3 attempt(s): ${method} ${URL_ASKED} failed with 429`,
      cause: expect.any(HttpStatusError),
    });
    await jest.runAllTimersAsync();
    await result;
    expect(fetchMock).toHaveBeenCalledTimes(TRANSIENT_RETRY.attempts);
  });

  it('asks once for a page that is not there, and fails with its status', async () => {
    fetchMock.mockImplementation(async () => new Response('', { status: 404 }));
    await expect(run()).rejects.toMatchObject({ name: 'HttpStatusError', status: 404 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('asks once when its caller wants no retry', async () => {
    fetchMock.mockImplementation(async () => new Response('', { status: 503 }));
    await expect(run({ retry: 'none' })).rejects.toMatchObject({ name: 'HttpStatusError', status: 503 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

it('asks again after a timeout, and after a body that breaks off', async () => {
  const broken = new Response(new ReadableStream({ start: (controller) => controller.error(Object.assign(new TypeError('terminated'), { cause: coded('UND_ERR_SOCKET') })) }));
  fetchMock.mockRejectedValueOnce(timeout()).mockResolvedValueOnce(broken).mockResolvedValueOnce(new Response('page'));
  const result = fetchText(URL_ASKED);
  await jest.runAllTimersAsync();
  await expect(result).resolves.toBe('page');
});

it('names the request when the answer is not JSON', async () => {
  fetchMock.mockImplementation(async () => new Response('<h1>Maintenance</h1>'));
  await expect(fetchJson(URL_ASKED)).rejects.toThrow(`GET ${URL_ASKED} did not answer with JSON`);
  await expect(postJson(URL_ASKED, QUERY)).rejects.toThrow(`POST ${URL_ASKED} did not answer with JSON`);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('sends no more requests, and drops the open one, once the work that asked is stopped', async () => {
  const signals: AbortSignal[] = [];
  fetchMock.mockImplementation(async (_url, init) => {
    if (init?.signal) signals.push(init.signal);
    if (fetchMock.mock.calls.length === 1) throw timeout();
    return await new Promise<Response>(() => {});
  });
  const stopped = Effect.runPromise(requested((signal) => fetchText(URL_ASKED, { signal })).pipe(Effect.timeoutOrElse({ duration: 5_000, orElse: () => Effect.succeed('stopped') })));
  await jest.advanceTimersByTimeAsync(5_000);
  await expect(stopped).resolves.toBe('stopped');
  expect(signals.map((signal) => signal.aborted)).toEqual([true, true]);
  await jest.runAllTimersAsync();
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('sends nothing more when it is stopped between two tries', async () => {
  fetchMock.mockImplementation(async () => new Response('', { status: 503 }));
  const stopped = Effect.runPromise(requested((signal) => fetchText(URL_ASKED, { signal })).pipe(Effect.timeoutOrElse({ duration: 500, orElse: () => Effect.succeed('stopped') })));
  await jest.advanceTimersByTimeAsync(500);
  await expect(stopped).resolves.toBe('stopped');
  await jest.runAllTimersAsync();
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('asks once, and says why, when a certificate is for another host', async () => {
  const error = socketFailure('ERR_TLS_CERT_ALTNAME_INVALID');
  fetchMock.mockRejectedValue(error);
  await expect(fetchText(URL_ASKED)).rejects.toMatchObject({
    message: `GET ${URL_ASKED} failed after 1 attempt(s): fetch failed (ERR_TLS_CERT_ALTNAME_INVALID: ERR_TLS_CERT_ALTNAME_INVALID)`,
    cause: error,
  });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

describe('a site with an incomplete certificate chain', () => {
  const requestMock = jest.mocked(request);
  const page = (...args: unknown[]) => {
    const response = Object.assign(new EventEmitter(), { statusCode: 200 });
    const answer = args.at(-1) as (response: unknown) => void;
    const end = () => {
      answer(response);
      response.emit('data', Buffer.from('page'));
      response.emit('end');
    };
    return Object.assign(new EventEmitter(), { end }) as never;
  };
  beforeEach(() => requestMock.mockReset());

  it('is asked again after a connection reset', async () => {
    requestMock.mockImplementationOnce(() => {
      const req = Object.assign(new EventEmitter(), { end: () => void Promise.resolve().then(() => req.emit('error', coded('ECONNRESET'))) });
      return req as never;
    });
    requestMock.mockImplementationOnce(page);
    const result = fetchPageText('https://usamasters.net/events');
    await jest.runAllTimersAsync();
    await expect(result).resolves.toBe('page');
    expect(requestMock).toHaveBeenCalledTimes(2);
  });

  it('is asked again after a timeout, which Node reports as an abort', async () => {
    jest.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(AbortSignal.abort(timeout()));
    requestMock.mockImplementationOnce(() => {
      const req = Object.assign(new EventEmitter(), { end: () => void req.emit('error', Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })) });
      return req as never;
    });
    requestMock.mockImplementationOnce(page);
    const result = fetchPageText('https://usamasters.net/events');
    await jest.runAllTimersAsync();
    await expect(result).resolves.toBe('page');
  });
});
