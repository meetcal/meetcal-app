import { MAINTAINED_WSOS } from '../../convex/lib/wsoSources';
import { runScraper } from '../../convex/scrapers/lib/sourceError';
import { sheetText, WSO_SOURCES } from '../../convex/scrapers/wsoRecords';

describe('maintained WSOs', () => {
  it('lists exactly the WSOs the wso-records job scrapes', () => {
    expect([...MAINTAINED_WSOS].sort()).toEqual(WSO_SOURCES.map((source) => source.wso).sort());
    expect(new Set(MAINTAINED_WSOS).size).toBe(MAINTAINED_WSOS.length);
  });
});

describe('Google Sheets requests', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
    jest.useRealTimers();
  });

  it('tries a throttled tab again after 2 and then 4 seconds', async () => {
    jest.useFakeTimers();
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(new Response('', { status: 429 }))
      .mockResolvedValueOnce(new Response('', { status: 429 }))
      .mockResolvedValueOnce(new Response('a,b', { status: 200 }));
    global.fetch = fetchMock as typeof fetch;
    const text = runScraper(sheetText('https://docs.google.com/x'));
    await jest.advanceTimersByTimeAsync(2000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(4000);
    await expect(text).resolves.toBe('a,b');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('gives up after four tries, and does not retry a missing tab', async () => {
    jest.useFakeTimers();
    const throttled = jest.fn(async () => new Response('', { status: 429 }));
    global.fetch = throttled as typeof fetch;
    const failed = expect(runScraper(sheetText('https://docs.google.com/x'))).rejects.toThrow('failed with 429');
    await jest.runAllTimersAsync();
    await failed;
    expect(throttled).toHaveBeenCalledTimes(4);

    const missing = jest.fn(async () => new Response('', { status: 404 }));
    global.fetch = missing as typeof fetch;
    await expect(runScraper(sheetText('https://docs.google.com/y'))).rejects.toThrow('failed with 404');
    expect(missing).toHaveBeenCalledTimes(1);
  });
});
