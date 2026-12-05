import { fetchJson, fetchPdf, fetchText, HttpStatusError, postJson } from '../../convex/scrapers/lib/http';
import { fetchJsonRetrying, fetchPdfRetrying, fetchTextRetrying, postJsonRetrying, TRANSIENT_RETRY } from '../../convex/scrapers/lib/transientFetch';

jest.mock('../../convex/scrapers/lib/http', () => ({
  ...jest.requireActual('../../convex/scrapers/lib/http'),
  fetchText: jest.fn(),
  fetchPdf: jest.fn(),
  fetchJson: jest.fn(),
  postJson: jest.fn(),
}));
const textMock = jest.mocked(fetchText);
const pdfMock = jest.mocked(fetchPdf);
const jsonMock = jest.mocked(fetchJson);
const postMock = jest.mocked(postJson);
const socketFailure = (code: string) => new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) });
const timeout = () => Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });

const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]);

const QUERY = { query: 'records' };
const OPTIONS = { timeoutMs: 60_000 };

const helpers = [
  { name: 'fetchTextRetrying', method: 'GET', run: (url: string) => fetchTextRetrying(url, 60_000), args: [60_000], mock: textMock as jest.Mock, ok: '<h2>Records</h2>' },
  { name: 'fetchPdfRetrying', method: 'GET', run: (url: string) => fetchPdfRetrying(url, 60_000), args: [60_000], mock: pdfMock as jest.Mock, ok: PDF },
  { name: 'fetchJsonRetrying', method: 'GET', run: (url: string) => fetchJsonRetrying(url, OPTIONS), args: [OPTIONS], mock: jsonMock as jest.Mock, ok: { items: [] } },
  { name: 'postJsonRetrying', method: 'POST', run: (url: string) => postJsonRetrying(url, QUERY, OPTIONS), args: [QUERY, OPTIONS], mock: postMock as jest.Mock, ok: { items: [] } },
] as const;

describe.each(helpers)('$name transient failures', ({ method, run, args, mock, ok }) => {
  const url = 'https://example.org/records';
  beforeEach(() => {
    for (const helperMock of [textMock, pdfMock, jsonMock, postMock]) helperMock.mockReset();
    jest.useFakeTimers();
  });
  afterEach(() => jest.useRealTimers());

  it('recovers after a connection reset and a connect timeout, 1 and then 2 seconds apart', async () => {
    mock.mockRejectedValueOnce(socketFailure('ECONNRESET'))
      .mockRejectedValueOnce(socketFailure('UND_ERR_CONNECT_TIMEOUT'))
      .mockResolvedValueOnce(ok);
    const result = run(url);
    await jest.advanceTimersByTimeAsync(999);
    expect(mock).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(mock).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(1_999);
    expect(mock).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toEqual(ok);
    expect(mock).toHaveBeenCalledTimes(3);
    expect(mock).toHaveBeenLastCalledWith(url, ...args);
  });

  it('retries a request timeout', async () => {
    mock.mockRejectedValueOnce(timeout()).mockResolvedValueOnce(ok);
    const result = run(url);
    await jest.runAllTimersAsync();
    await expect(result).resolves.toEqual(ok);
    expect(mock).toHaveBeenCalledTimes(2);
  });

  it('fails after three transient failures, naming the URL and keeping the error', async () => {
    const error = socketFailure('ECONNRESET');
    mock.mockRejectedValue(error);
    const result = expect(run(url)).rejects.toMatchObject({
      message: `${method} ${url} failed after 3 attempt(s): fetch failed (ECONNRESET: ECONNRESET)`,
      cause: error,
    });
    await jest.runAllTimersAsync();
    await result;
    expect(mock).toHaveBeenCalledTimes(TRANSIENT_RETRY.attempts);
  });

  it.each([429, 500, 502, 503])('recovers from a %i, 1 and then 2 seconds apart', async (status) => {
    mock.mockRejectedValueOnce(new HttpStatusError(url, status, method))
      .mockRejectedValueOnce(new HttpStatusError(url, status, method))
      .mockResolvedValueOnce(ok);
    const result = run(url);
    await jest.advanceTimersByTimeAsync(999);
    expect(mock).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(mock).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(2_000);
    await expect(result).resolves.toEqual(ok);
    expect(mock).toHaveBeenCalledTimes(3);
  });

  it('fails after three throttled answers, naming the URL and the status', async () => {
    const error = new HttpStatusError(url, 429, method);
    mock.mockRejectedValue(error);
    const result = expect(run(url)).rejects.toMatchObject({
      message: `${method} ${url} failed after 3 attempt(s): ${method} ${url} failed with 429`,
      cause: error,
    });
    await jest.runAllTimersAsync();
    await result;
    expect(mock).toHaveBeenCalledTimes(TRANSIENT_RETRY.attempts);
  });

  it.each([
    ['a 404', new HttpStatusError('https://example.org/records', 404)],
    ['a 403', new HttpStatusError('https://example.org/records', 403)],
    ['a 401', new HttpStatusError('https://example.org/records', 401, 'POST')],
    ['an expired certificate', socketFailure('CERT_HAS_EXPIRED')],
    ['a certificate for another host', socketFailure('ERR_TLS_CERT_ALTNAME_INVALID')],
    ['a body that is not a PDF', new Error('GET https://example.org/records returned text/html, not a PDF (512 bytes)')],
    ['an unclassified fetch error', new TypeError('unexpected error')],
  ])('does not retry %s', async (_, error) => {
    mock.mockRejectedValue(error);
    await expect(run(url)).rejects.toMatchObject({ message: expect.stringContaining('failed after 1 attempt(s)'), cause: error });
    expect(mock).toHaveBeenCalledTimes(1);
  });
});
