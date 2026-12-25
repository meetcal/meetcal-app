import { HARD_STOP_MS, NOT_REACHED, OUT_OF_TIME, RUN_BUDGET_MS } from '../../convex/scrapers/lib/budget';
import { fetchBytes } from '../../convex/scrapers/lib/http';
import { pdfLines } from '../../convex/scrapers/lib/pdf';
import { parseMeetInfo } from '../../convex/scrapers/parse/intlRankings';
import { run } from '../../convex/scrapers/intlRankings';
import { describeFailure } from '../../convex/lib/cronAlerts';
import { handlerOf } from '../support/fakeDb';

jest.mock('../../convex/scrapers/lib/http', () => ({
  ...jest.requireActual('../../convex/scrapers/lib/http'),
  fetchText: jest.fn(async () => 'standings page'),
  fetchBytes: jest.fn(async (url: string) => new TextEncoder().encode(url)),
}));
jest.mock('../../convex/scrapers/lib/pdf', () => ({
  pdfLines: jest.fn(async (bytes: Uint8Array) => [[new TextDecoder().decode(bytes)]]),
}));
jest.mock('../../convex/scrapers/parse/intlRankings', () => ({
  RANKINGS_PAGE_URL: 'https://example.test/standings',
  discoverRankingPdfs: () => [
    { title: 'Worlds - Women', url: 'https://cdn.test/women.pdf' },
    { title: 'Worlds - Men', url: 'https://cdn.test/men.pdf' },
    { title: 'Pan Ams - Men', url: 'https://cdn.test/panams.pdf' },
  ],
  parseMeetInfo: jest.fn((_lines: string[], title: string) => ({
    meet_name: title.split(' - ')[0],
    gender: title.split(' - ')[1],
    age_category: 'Senior',
  })),
  parseRankingsTable: (lines: string[]) => [{ ranking: 1, name: lines[0], weight_class: '71', total: 200, percent_a: 99 }],
}));

type Args = { dryRun?: boolean; allowShrink?: boolean };

describe('intl-rankings run (#218)', () => {
  it('stores the other groups when one fails to store, skips the prune, and fails naming that PDF', async () => {
    const runMutation = jest.fn(async (_ref: unknown, args: { meet?: string; gender?: string }) => {
      if (args.meet === 'Worlds' && args.gender === 'Men') throw new Error('Duplicate intl ranking in payload: 1 / A');
      return { inserted: 1, updated: 0, unchanged: 0, deleted: 0 };
    });
    const failure = await handlerOf<Args>(run)({ runMutation }, {}).catch((error: unknown) => error);

    const stored = runMutation.mock.calls.map(([, args]) => `${args.meet} ${args.gender}`);
    expect(stored).toEqual(['Worlds Women', 'Worlds Men', 'Pan Ams Men']);
    expect(runMutation.mock.calls.some(([, args]) => 'groups' in args)).toBe(false);
    const described = describeFailure(failure);
    expect(described.failedSources).toEqual(['Worlds - Men']);
    expect(described.error).toContain('Duplicate intl ranking in payload');
  });

  const failsOnTheSecondCall = (mock: unknown) => {
    const real = (mock as jest.Mock).getMockImplementation() as (...args: unknown[]) => unknown;
    (mock as jest.Mock).mockImplementationOnce(real).mockImplementationOnce(() => {
      throw new Error('cannot be read');
    });
  };

  it.each([
    ['fetched', fetchBytes],
    ['decoded', pdfLines],
    ['parsed', parseMeetInfo],
  ])('stores the other groups, skips the prune and names the PDF when one cannot be %s', async (_step, mock) => {
    failsOnTheSecondCall(mock);
    const runMutation = jest.fn(async (_ref: unknown, _args: { meet?: string; gender?: string }) => ({ inserted: 1, updated: 0, unchanged: 0, deleted: 0 }));
    const failure = await handlerOf<Args>(run)({ runMutation }, {}).catch((error: unknown) => error);
    expect(runMutation.mock.calls.map(([, args]) => `${args.meet} ${args.gender}`)).toEqual(['Worlds Women', 'Pan Ams Men']);
    expect(describeFailure(failure)).toMatchObject({ failedSources: ['Worlds - Men'], error: expect.stringContaining('https://cdn.test/men.pdf: cannot be read') });
  });

  describe('the time budget', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());
    const stores = () => jest.fn(async (_ref: unknown, _args: { meet?: string; gender?: string }) => ({ inserted: 1, updated: 0, unchanged: 0, deleted: 0 }));
    const storedBy = (runMutation: ReturnType<typeof stores>) => runMutation.mock.calls.map(([, args]) => `${args.meet} ${args.gender}`);

    it('stores the PDFs read in time and names the ones it did not reach', async () => {
      jest.mocked(fetchBytes).mockImplementationOnce(async (url) => {
        jest.advanceTimersByTime(RUN_BUDGET_MS);
        return new TextEncoder().encode(url);
      });
      const runMutation = stores();
      const failure = await handlerOf<Args>(run)({ runMutation }, {}).catch((error: unknown) => error);
      expect(storedBy(runMutation)).toEqual(['Worlds Women']);
      expect(describeFailure(failure)).toMatchObject({ failedSources: ['Pan Ams - Men', 'Worlds - Men'], error: expect.stringContaining(NOT_REACHED) });
    });

    it('stops a PDF still downloading at the hard stop, and its request with it', async () => {
      jest.mocked(fetchBytes).mockImplementationOnce(() => new Promise(() => {}));
      const failure = handlerOf<Args>(run)({ runMutation: stores() }, {}).catch((error: unknown) => error);
      await jest.advanceTimersByTimeAsync(HARD_STOP_MS);
      expect(describeFailure(await failure).error).toContain(OUT_OF_TIME);
      expect(jest.mocked(fetchBytes).mock.lastCall?.[1]?.signal?.aborted).toBe(true);
    });
  });

  it('prunes when every group was stored', async () => {
    const runMutation = jest.fn(async (_ref: unknown, args: Record<string, unknown>) =>
      'groups' in args ? { deletedGroups: [] } : { inserted: 0, updated: 0, unchanged: 1, deleted: 0 },
    );
    const result = await handlerOf<Args, { groups: unknown[] }>(run)({ runMutation }, {});
    expect(result.groups).toHaveLength(3);
    expect(runMutation.mock.calls.filter(([, args]) => 'groups' in args)).toHaveLength(1);
  });

  it('fails as a source failure when the prune refuses', async () => {
    const runMutation = jest.fn(async (_ref: unknown, args: Record<string, unknown>) => {
      if ('groups' in args) throw new Error('refusing to delete 9 of 12 stored groups');
      return { inserted: 0, updated: 0, unchanged: 1, deleted: 0 };
    });
    const failure = await handlerOf<Args>(run)({ runMutation }, {}).catch((error: unknown) => error);
    expect(describeFailure(failure)).toMatchObject({ failedSources: ['prune'], error: expect.stringContaining('refusing to delete 9') });
  });
});
