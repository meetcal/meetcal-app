import { describeFailure } from '../../convex/lib/cronAlerts';
import { fetchBytes } from '../../convex/scrapers/lib/http';
import { pdfRunLines } from '../../convex/scrapers/lib/pdf';
import { run } from '../../convex/scrapers/usamw';
import { handlerOf } from '../support/fakeDb';

const STORAGE = 'https://storage.googleapis.com/bucket';

jest.mock('../../convex/scrapers/lib/http', () => ({
  ...jest.requireActual('../../convex/scrapers/lib/http'),
  fetchBytes: jest.fn(async (url: string) => new TextEncoder().encode(url)),
}));
jest.mock('../../convex/scrapers/lib/incompleteChain', () => ({
  fetchPageText: jest.fn(async () => `<a href="${STORAGE}/a?fileName=NM2026-men.pdf">Men</a><a href="${STORAGE}/b?fileName=NM2026-women.pdf">Women</a>`),
}));
jest.mock('../../convex/scrapers/lib/pdf', () => ({ pdfRunLines: jest.fn() }));

const pdfMock = pdfRunLines as jest.Mock;
const store = (refusal?: string) =>
  jest.fn(async (_ref: unknown, args: Record<string, unknown>) => {
    if ('rows' in args) return (args.rows as unknown[]).map(() => ({ wasInsert: true, wasChanged: true }));
    if (refusal && !args.allowShrink) throw new Error(refusal);
    return { deleted: ['Masters 40 Men 90kg'] };
  });
const runWith = (runMutation: ReturnType<typeof store>) => handlerOf<Record<string, never>>(run)({ runMutation }, {});

describe('USAMW run', () => {
  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    pdfMock.mockImplementation(async (bytes: Uint8Array) =>
      new TextDecoder().decode(bytes).includes('women') ? [['W40-44', '63 SNA 70 DOE 2025']] : [['M40-44', '95 SNA 140 ROE 2025']],
    );
  });
  afterEach(() => jest.restoreAllMocks());

  it('stores the classes of both record books', async () => {
    const runMutation = store();
    await expect(runWith(runMutation)).resolves.toMatchObject({ inserted: 2, deleted: ['Masters 40 Men 90kg'], failedSections: [] });
    const upsert = runMutation.mock.calls.map(([, args]) => args).find((args) => 'rows' in args);
    expect(upsert).toMatchObject({
      rows: [
        { recordType: 'USAMW', gender: 'Men', weightClass: '95kg', snatchRecord: 140 },
        { recordType: 'USAMW', gender: 'Women', weightClass: '63kg', snatchRecord: 70 },
      ],
    });
  });

  it('stores nothing and rejects with the original error when a book cannot be fetched or read', async () => {
    const runMutation = store();
    const dropped = new TypeError('fetch failed');
    (fetchBytes as jest.Mock).mockRejectedValueOnce(dropped);
    await expect(runWith(runMutation)).rejects.toBe(dropped);
    const broken = new RangeError('Invalid PDF structure');
    pdfMock.mockRejectedValueOnce(broken);
    await expect(runWith(runMutation)).rejects.toBe(broken);
    expect(runMutation).not.toHaveBeenCalled();
  });

  it('writes nothing and names the refusal when the prune refuses', async () => {
    const runMutation = store('refusing to delete 9 of 10 classes');
    const failure = await runWith(runMutation).catch((error: unknown) => error);
    expect(describeFailure(failure)).toMatchObject({ failedSources: ['sync'], error: expect.stringContaining('refusing to delete 9') });
    expect(runMutation).toHaveBeenCalledTimes(1);
  });
});
