import { fetchJson, fetchPdf, fetchText, postJson } from '../../convex/scrapers/lib/http';
import { runScraper } from '../../convex/scrapers/lib/sourceError';
import { WSO_SOURCES } from '../../convex/scrapers/wsoRecords';

jest.mock('../../convex/scrapers/lib/http', () => ({
  ...jest.requireActual('../../convex/scrapers/lib/http'),
  fetchText: jest.fn(),
  fetchPdf: jest.fn(),
  fetchJson: jest.fn(),
  postJson: jest.fn(),
}));
const record = (wso: string) => ({ wso, ageCategory: 'Senior', gender: 'Men', weightClass: '65', snatchRecord: 100, cjRecord: 120, totalRecord: 220 });
jest.mock('../../convex/scrapers/parse/wso/newEngland', () => ({
  ...jest.requireActual('../../convex/scrapers/parse/wso/newEngland'),
  parseNewEngland: (rows: unknown[], wso: string) => rows.map(() => record(wso)),
}));

const textMock = jest.mocked(fetchText);
const pdfMock = jest.mocked(fetchPdf);
const jsonMock = jest.mocked(fetchJson);
const postMock = jest.mocked(postJson);

const source = (wso: string) => {
  const found = WSO_SOURCES.find((s) => s.wso === wso);
  if (!found) throw new Error(`no source for ${wso}`);
  return found;
};

async function scrape(wso: string) {
  const settled = runScraper(source(wso).scrape).then((value) => ({ value }), (error: unknown) => ({ error }));
  await jest.runAllTimersAsync();
  return await settled;
}

describe('New England reads its records collection', () => {
  const tokensUrl = 'https://www.newenglandweightlifting.com/_api/v1/access-tokens';
  const queryUrl = 'https://www.newenglandweightlifting.com/_api/cloud-data/v2/items/query';
  const tokens = { apps: { '8f099af5-b472-4119-abfb-029f1f372d34': { accessToken: 'visitor-token' } } };
  const page = (size: number) => ({ dataItems: Array.from({ length: size }, () => ({ data: {} })) });

  beforeEach(() => {
    textMock.mockReset();
    pdfMock.mockReset();
    jsonMock.mockReset().mockResolvedValue(tokens);
    postMock.mockReset().mockResolvedValueOnce(page(200)).mockResolvedValueOnce(page(200)).mockResolvedValueOnce(page(7));
    jest.useFakeTimers();
  });
  afterEach(() => jest.useRealTimers());

  it('pages the collection with a fresh visitor token until a short page, fetching no page or PDF', async () => {
    const result = await scrape('New England');
    expect(result).toEqual({ value: expect.any(Array) });
    expect((result as { value: unknown[] }).value).toHaveLength(407);
    expect(jsonMock.mock.calls.map(([url]) => url)).toEqual([tokensUrl]);
    expect(postMock.mock.calls.map(([url, body, options]) => [url, body, options])).toEqual(
      [0, 200, 400].map((offset) => [
        queryUrl,
        { dataCollectionId: 'NewEnglandWeightliftingRecords', query: { paging: { limit: 200, offset } } },
        expect.objectContaining({ headers: { authorization: 'Bearer visitor-token' } }),
      ]),
    );
    expect(textMock).not.toHaveBeenCalled();
    expect(pdfMock).not.toHaveBeenCalled();
  });

  it('gives up past its page limit instead of looping forever', async () => {
    postMock.mockReset().mockResolvedValue(page(200));
    const result = await scrape('New England');
    expect(result).toEqual({ error: expect.objectContaining({ message: 'New England records run past 25 pages of 200' }) });
    expect(postMock).toHaveBeenCalledTimes(25);
  });
});
