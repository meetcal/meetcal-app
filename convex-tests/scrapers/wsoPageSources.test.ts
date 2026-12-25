import { fetchPdf, fetchText } from '../../convex/scrapers/lib/http';
import { runScraper } from '../../convex/scrapers/lib/sourceError';
import { WSO_SOURCES } from '../../convex/scrapers/wsoRecords';

jest.mock('../../convex/scrapers/lib/http', () => ({ ...jest.requireActual('../../convex/scrapers/lib/http'), fetchText: jest.fn(), fetchPdf: jest.fn() }));
jest.mock('../../convex/scrapers/lib/pdf', () => ({
  pdfLines: jest.fn(async () => [['line']]),
  pdfRunLines: jest.fn(async () => [[{ text: 'line', runs: [] }]]),
}));
const mockRecord = (wso: string) => ({ wso, ageCategory: 'Senior', gender: 'Men', weightClass: '65', snatchRecord: 100, cjRecord: 120, totalRecord: 220 });
jest.mock('../../convex/scrapers/parse/wso/illinois', () => ({
  illinoisPdfHref: () => '/records.pdf',
  parseIllinois: (_: unknown, wso: string) => ({ records: [mockRecord(wso)], warnings: [] }),
}));
jest.mock('../../convex/scrapers/parse/wso/mountainSouth', () => ({
  mountainSouthPdfUrls: () => ['https://mountainsouth.org/a.pdf', 'https://mountainsouth.org/b.pdf'],
  parseMountainSouth: (_: unknown, wso: string) => [mockRecord(wso)],
}));
jest.mock('../../convex/scrapers/parse/wso/newYork', () => ({
  newYorkPdfUrls: () => ['https://www.nywso.com/a.pdf'],
  parseNewYork: (_: unknown, wso: string) => [mockRecord(wso)],
}));
jest.mock('../../convex/scrapers/parse/wso/missouriValley', () => ({
  ...jest.requireActual('../../convex/scrapers/parse/wso/missouriValley'),
  missouriValleyLines: () => ['line'],
  parseMissouriValley: () => [mockRecord('Missouri Valley')],
}));

it.each([
  ['Illinois', 'https://www.illinoisweightlifting.com/', ['https://www.illinoisweightlifting.com/records.pdf']],
  ['Mountain South', 'https://mountainsouth.org/records/', ['https://mountainsouth.org/a.pdf', 'https://mountainsouth.org/b.pdf']],
  ['New York', 'https://www.nywso.com/state-records', ['https://www.nywso.com/a.pdf']],
  ['Missouri Valley', 'https://missourivalleyweightlifting.org/records/', []],
])('%s reads its records page and every PDF the page links', async (wso, page, pdfs) => {
  jest.mocked(fetchText).mockReset().mockResolvedValue('<html></html>');
  jest.mocked(fetchPdf).mockReset().mockResolvedValue(new Uint8Array());
  const source = WSO_SOURCES.find((listed) => listed.wso === wso);
  expect(await (source && runScraper(source.scrape))).toEqual((pdfs.length ? pdfs : [page]).map(() => expect.objectContaining({ wso })));
  expect(jest.mocked(fetchText).mock.calls.map(([url]) => url)).toEqual([page]);
  expect(jest.mocked(fetchPdf).mock.calls.map(([url]) => url)).toEqual(pdfs);
});
