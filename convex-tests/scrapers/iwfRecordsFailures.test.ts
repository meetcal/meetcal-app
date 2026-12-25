import { describeFailure } from '../../convex/lib/cronAlerts';
import { run } from '../../convex/scrapers/iwfRecords';
import { UNBLOCK_URL } from '../../convex/scrapers/lib/browserless';
import { parseIwfWikitext } from '../../convex/scrapers/parse/iwfRecords';
import { parseIwfSiteHtml } from '../../convex/scrapers/parse/iwfSite';
import { handlerOf } from '../support/fakeDb';

jest.mock('../../convex/scrapers/parse/iwfRecords', () => ({ ...jest.requireActual('../../convex/scrapers/parse/iwfRecords'), parseIwfWikitext: jest.fn() }));
jest.mock('../../convex/scrapers/parse/iwfSite', () => ({ ...jest.requireActual('../../convex/scrapers/parse/iwfSite'), parseIwfSiteHtml: jest.fn() }));

const wikitextParser = jest.mocked(parseIwfWikitext);
const siteParser = jest.mocked(parseIwfSiteHtml);
const runMutation = jest.fn();
const runQuery = jest.fn();
const runJob = () => handlerOf<object, { source: string }>(run)({ runMutation, runQuery }, {});
const rejectionOf = (outcome: Promise<unknown>) => outcome.then(() => undefined, (error: unknown) => error);

function serve(browserless: () => Response) {
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (url) => (url === UNBLOCK_URL ? browserless() : Response.json({ parse: { wikitext: 'wiki' } })));
}

beforeEach(() => {
  process.env.BROWSERLESS_TOKEN = 'browserless-test-token';
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  serve(() => Response.json({ content: 'iwf page' }));
  wikitextParser.mockReset().mockReturnValue([]);
  siteParser.mockReset().mockReturnValue([]);
  runMutation.mockReset().mockResolvedValue({ inserted: 0, updated: 0, deleted: 0, unchanged: 0, changes: [] });
  runQuery.mockReset().mockResolvedValue([]);
});

afterEach(() => {
  delete process.env.BROWSERLESS_TOKEN;
  jest.restoreAllMocks();
});

it("falls back to Wikipedia when an iwf.sport page's layout cannot be read", async () => {
  siteParser.mockImplementation(() => {
    throw new TypeError('no records table');
  });
  expect((await runJob()).source).toBe('wikipedia');
  expect(console.warn).toHaveBeenCalledWith('iwf-world-records: iwf.sport failed, using Wikipedia: no records table');
});

it('fails with the error the parser threw, so Sentry and the cron email show its name and stack', async () => {
  delete process.env.BROWSERLESS_TOKEN;
  const layoutChanged = new TypeError('no records table');
  wikitextParser.mockImplementation(() => {
    throw layoutChanged;
  });
  expect(await rejectionOf(runJob())).toBe(layoutChanged);
  expect(runMutation).not.toHaveBeenCalled();
});

it('fails with the error a refused write or read threw', async () => {
  const refusedWrite = new Error('replaceRecordSet: too many deletions');
  runMutation.mockRejectedValue(refusedWrite);
  expect(await rejectionOf(runJob())).toBe(refusedWrite);

  siteParser.mockImplementation(() => {
    throw new Error('no records table');
  });
  const refusedRead = new Error('storedRecords timed out');
  runQuery.mockRejectedValue(refusedRead);
  expect(await rejectionOf(runJob())).toBe(refusedRead);
});

it('names the refused token and the write when both fail', async () => {
  serve(() => new Response('Invalid API key.', { status: 401 }));
  runMutation.mockRejectedValue(new Error('replaceRecordSet: too many deletions'));
  const failure = describeFailure(await rejectionOf(runJob()));
  expect(failure.failedSources).toEqual(['browserless', 'wikipedia']);
  expect(failure.error).toContain('replaceRecordSet: too many deletions');
});
