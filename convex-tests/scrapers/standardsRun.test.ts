import { fetchBytes, fetchText } from '../../convex/scrapers/lib/http';
import { pdfLines } from '../../convex/scrapers/lib/pdf';
import { run } from '../../convex/scrapers/standards';
import { handlerOf } from '../support/fakeDb';

jest.mock('../../convex/scrapers/lib/http', () => ({
  ...jest.requireActual('../../convex/scrapers/lib/http'),
  fetchText: jest.fn(),
  fetchBytes: jest.fn(),
}));
jest.mock('../../convex/scrapers/lib/pdf', () => ({ pdfLines: jest.fn() }));

const pageMock = fetchText as jest.Mock;
const bytesMock = fetchBytes as jest.Mock;
const linesMock = pdfLines as jest.Mock;

const IN_FORCE = ['Standards through July 31, 2099', "Senior Women's A Standards", 'Category 48 53', 'Total 181 199', "Senior Women's B Standards", 'Category 48 53', 'Total 172 189'];
const NOT_YET = ['Standards that take effect August 1, 2099', "Senior Women's A Standards", 'Category 49', 'Total 185'];

const store = () =>
  jest.fn(async (_ref: unknown, args: Record<string, unknown>) =>
    'rows' in args ? (args.rows as unknown[]).map(() => ({ wasInsert: true, wasChanged: true })) : { deleted: ['Senior Women 45kg'] },
  );
const runWith = (runMutation: ReturnType<typeof store>) => handlerOf<Record<string, never>>(run)({ runMutation }, {});

describe('USAW standards run', () => {
  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    pageMock.mockResolvedValue('<a href="/files/standards.pdf">A and B Standards</a>');
    bytesMock.mockResolvedValue(new Uint8Array(1));
    linesMock.mockResolvedValue([IN_FORCE, NOT_YET]);
  });
  afterEach(() => jest.restoreAllMocks());

  it('stores the standards in force today as USAW, and leaves out the ones that take effect later', async () => {
    const runMutation = store();
    await expect(runWith(runMutation)).resolves.toMatchObject({ pdfUrl: 'https://www.usaweightlifting.org/files/standards.pdf', inserted: 2, deleted: ['Senior Women 45kg'] });
    expect(runMutation.mock.calls.find(([, args]) => 'rows' in args)?.[1]).toEqual({
      rows: [
        { federation: 'USAW', ageCategory: 'Senior', gender: 'Women', weightClass: '48kg', standardA: 181, standardB: 172 },
        { federation: 'USAW', ageCategory: 'Senior', gender: 'Women', weightClass: '53kg', standardA: 199, standardB: 189 },
      ],
    });
    for (const [, args] of runMutation.mock.calls.filter(([, sent]) => 'keep' in sent)) expect(args).toMatchObject({ federation: 'USAW', allowShrink: false });
  });

  it('writes nothing and rejects with the original error when the page or the PDF cannot be read', async () => {
    const runMutation = store();
    const dropped = new TypeError('fetch failed');
    pageMock.mockRejectedValueOnce(dropped);
    await expect(runWith(runMutation)).rejects.toBe(dropped);
    bytesMock.mockRejectedValueOnce(dropped);
    await expect(runWith(runMutation)).rejects.toBe(dropped);
    const broken = new RangeError('Invalid PDF structure');
    linesMock.mockRejectedValueOnce(broken);
    await expect(runWith(runMutation)).rejects.toBe(broken);
    expect(runMutation).not.toHaveBeenCalled();
  });

  it('writes nothing when there is no PDF link, no standard in the PDF, none in force, or two for one class', async () => {
    const runMutation = store();
    pageMock.mockResolvedValueOnce('<p>Moved</p>');
    await expect(runWith(runMutation)).rejects.toThrow('no standards PDF link');
    linesMock.mockResolvedValueOnce([['Coming soon']]);
    await expect(runWith(runMutation)).rejects.toThrow('nothing parsed from');
    linesMock.mockResolvedValueOnce([NOT_YET]);
    await expect(runWith(runMutation)).rejects.toThrow('none of the 1 parsed');
    linesMock.mockResolvedValueOnce([IN_FORCE.slice(1), IN_FORCE]);
    await expect(runWith(runMutation)).rejects.toThrow('two standards in force');
    expect(runMutation).not.toHaveBeenCalled();
  });
});
