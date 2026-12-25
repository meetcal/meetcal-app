import { run } from '../../convex/scrapers/bwlQualifyingTotals';
import { fetchPdf, HttpStatusError } from '../../convex/scrapers/lib/http';
import { pdfLines } from '../../convex/scrapers/lib/pdf';
import { parseBritishTotals } from '../../convex/scrapers/parse/bwlQualifyingTotals';
import { handlerOf } from '../support/fakeDb';

jest.mock('../../convex/scrapers/lib/http', () => ({
  ...jest.requireActual('../../convex/scrapers/lib/http'),
  fetchJson: jest.fn(async () => []),
  fetchPdf: jest.fn(async (url: string) => new TextEncoder().encode(url)),
}));
jest.mock('../../convex/scrapers/lib/pdf', () => ({ pdfLines: jest.fn(async (bytes: Uint8Array) => [[new TextDecoder().decode(bytes)]]) }));
jest.mock('../../convex/scrapers/parse/bwlQualifyingTotals', () => ({
  BWL_CHAMPIONSHIP_PAGES: 'https://bwl.test/pages',
  britishTotalsFiles: () => [{ url: 'https://bwl.test/senior.pdf' }, { url: 'https://bwl.test/youth.pdf' }],
  parseBritishTotals: jest.fn((_file: unknown, [[url]]: [[string]]) => ({ eventName: url, rows: [] })),
}));

const COUNTS = { inserted: 1, updated: 0, deleted: 0, unchanged: 0 };
const store = () => jest.fn(async (_ref: unknown, _args: Record<string, unknown>) => COUNTS);
const runWith = (runMutation: ReturnType<typeof store>, dryRun?: boolean) => handlerOf<{ dryRun?: boolean }>(run)({ runMutation }, { dryRun });

describe('British qualifying totals run', () => {
  beforeEach(() => jest.spyOn(console, 'log').mockImplementation(() => {}));
  afterEach(() => jest.restoreAllMocks());

  it('stores each document as its own set', async () => {
    const runMutation = store();
    await expect(runWith(runMutation)).resolves.toMatchObject({
      written: [
        { eventName: 'https://bwl.test/senior.pdf', ...COUNTS },
        { eventName: 'https://bwl.test/youth.pdf', ...COUNTS },
      ],
    });
    expect(runMutation.mock.calls.map(([, args]) => args)).toEqual([
      { eventName: 'https://bwl.test/senior.pdf', rows: [], federation: 'BWL' },
      { eventName: 'https://bwl.test/youth.pdf', rows: [], federation: 'BWL' },
    ]);
  });

  it('reads everything and stores nothing in a dry run', async () => {
    const runMutation = store();
    await expect(runWith(runMutation, true)).resolves.toMatchObject({ sets: [{}, {}], written: [] });
    expect(runMutation).not.toHaveBeenCalled();
  });

  it('stores nothing when a later document cannot be fetched, read or parsed', async () => {
    const runMutation = store();
    (fetchPdf as jest.Mock).mockResolvedValueOnce(new Uint8Array()).mockRejectedValueOnce(new HttpStatusError('https://bwl.test/youth.pdf', 404));
    await expect(runWith(runMutation)).rejects.toThrow('GET https://bwl.test/youth.pdf failed after 1 attempt(s)');

    const broken = new RangeError('Invalid PDF structure');
    (pdfLines as jest.Mock).mockResolvedValueOnce([['first']]).mockRejectedValueOnce(broken);
    await expect(runWith(runMutation)).rejects.toBe(broken);

    const unparsed = new TypeError('no totals table');
    (parseBritishTotals as jest.Mock).mockReturnValueOnce({ eventName: 'first', rows: [] }).mockImplementationOnce(() => {
      throw unparsed;
    });
    await expect(runWith(runMutation)).rejects.toBe(unparsed);
    expect(runMutation).not.toHaveBeenCalled();
  });

  it('stops at the write that fails and rejects with its error', async () => {
    const refused = new Error('refusing to remove 9 of 10 classes');
    const runMutation = store().mockRejectedValueOnce(refused);
    await expect(runWith(runMutation)).rejects.toBe(refused);
    expect(runMutation).toHaveBeenCalledTimes(1);
  });

  it('refuses two documents for one event', async () => {
    (parseBritishTotals as jest.Mock).mockReturnValueOnce({ eventName: 'British Seniors', rows: [] }).mockReturnValueOnce({ eventName: 'British Seniors', rows: [] });
    const runMutation = store();
    await expect(runWith(runMutation)).rejects.toThrow('multiple British qualification documents for British Seniors');
    expect(runMutation).not.toHaveBeenCalled();
  });
});
