import { run } from '../../convex/scrapers/umwf';
import { describeFailure } from '../../convex/lib/cronAlerts';
import { HARD_STOP_MS, NOT_REACHED, OUT_OF_TIME, RUN_BUDGET_MS } from '../../convex/scrapers/lib/budget';
import { fetchText, THROTTLED_RETRY } from '../../convex/scrapers/lib/http';
import { parseUmwfSheet } from '../../convex/scrapers/parse/umwf';
import { handlerOf } from '../support/fakeDb';

const mockSheet = [
  ',94 kg Category,Weight,Name,Year Born,Nation,Date,Where,Age',
  ',Total,250,"DOE, John",1971,USA,13-June-2025,Singapore,54',
  ',98 kg Category (retired after Singapore World Cup),Weight,Name,Year Born,Nation,Date,Where,Age',
  ',Total,202,"SCHULTZ, Anthony",1971,AUS,13-June-2025,Singapore,54',
].join('\n');

jest.mock('../../convex/scrapers/lib/http', () => ({
  ...jest.requireActual('../../convex/scrapers/lib/http'),
  fetchText: jest.fn(async (url: string) => {
    if (url === 'tab-55') throw new Error('fetch failed with 500');
    return mockSheet;
  }),
}));
jest.mock('../../convex/scrapers/parse/umwf', () => {
  const actual = jest.requireActual<typeof import('../../convex/scrapers/parse/umwf')>('../../convex/scrapers/parse/umwf');
  return {
    ...actual,
    parseUmwfSheet: jest.fn(actual.parseUmwfSheet),
    MEN_SHEETS: [
      ['Masters 50', '50'],
      ['Masters 55', '55'],
    ],
    WOMEN_SHEETS: [],
    sheetCsvUrl: (_base: string, gid: string) => `tab-${gid}`,
  };
});

function mutations(refuse = false) {
  return jest.fn(async (_ref: unknown, args: Record<string, unknown>) => {
    if ('recordType' in args) {
      if (refuse && !args.allowShrink) throw new Error('refusing to delete every stored UMWF record class of Masters 50 Men');
      return { deleted: args.dryRun ? [] : ['Masters 50 Men 98kg'] };
    }
    return (args.rows as unknown[]).map(() => ({ wasInsert: false, wasChanged: false }));
  });
}

describe('UMWF run (#414, #255)', () => {
  it('sends a lift the sheet leaves empty as missing (#573)', async () => {
    const runMutation = mutations();
    await handlerOf<Record<string, never>>(run)({ runMutation }, {}).catch(() => {});
    const upsert = runMutation.mock.calls.map(([, args]) => args).find((args) => 'rows' in args) as { rows: Record<string, unknown>[] };
    expect(upsert.rows.length).toBeGreaterThan(0);
    for (const row of upsert.rows) {
      expect(row.totalRecord).toBeGreaterThan(0);
      expect(row.snatchRecord).toBeUndefined();
      expect(row.cjRecord).toBeUndefined();
    }
  });

  it('prunes only the tabs it read, leaves out the retired class, and still fails naming the tab it could not read', async () => {
    const runMutation = mutations();
    const failure = await handlerOf<Record<string, never>>(run)({ runMutation }, {}).catch((error: unknown) => error);
    expect(describeFailure(failure).failedSources).toEqual(['Men Masters 55']);
    const prune = runMutation.mock.calls.map(([, args]) => args).find((args) => 'recordType' in args && !args.dryRun);
    expect(prune).toMatchObject({
      recordType: 'UMWF',
      groups: [{ ageCategory: 'Masters 50', gender: 'Men' }],
      keep: [{ ageCategory: 'Masters 50', gender: 'Men', weightClass: '94kg' }],
    });
  });

  it('keeps the failed tabs in the alert when the prune refuses, and writes nothing', async () => {
    const runMutation = mutations(true);
    const failure = await handlerOf<Record<string, never>>(run)({ runMutation }, {}).catch((error: unknown) => error);
    expect(describeFailure(failure).failedSources).toEqual(['Men Masters 55', 'sync']);
    expect(runMutation.mock.calls.every(([, args]) => 'recordType' in args && args.dryRun)).toBe(true);
  });

  describe('the time budget', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('stores the tabs read in time and names the ones it did not reach', async () => {
      jest.mocked(fetchText).mockImplementationOnce(async () => {
        jest.advanceTimersByTime(RUN_BUDGET_MS);
        return mockSheet;
      });
      const runMutation = mutations();
      const failure = await handlerOf<Record<string, never>>(run)({ runMutation }, {}).catch((error: unknown) => error);
      expect(describeFailure(failure)).toMatchObject({ failedSources: ['Men Masters 55'], error: expect.stringContaining(NOT_REACHED) });
      expect(runMutation.mock.calls.map(([, args]) => args).find((args) => 'rows' in args)).toMatchObject({ rows: [{ ageCategory: 'Masters 50' }] });
    });

    it('stops a tab still loading at the hard stop, and its request with it', async () => {
      jest.mocked(fetchText).mockImplementationOnce(() => new Promise(() => {}));
      const failure = handlerOf<Record<string, never>>(run)({ runMutation: mutations() }, {}).catch((error: unknown) => error);
      await jest.advanceTimersByTimeAsync(HARD_STOP_MS);
      expect(describeFailure(await failure).error).toContain(OUT_OF_TIME);
      expect(jest.mocked(fetchText).mock.lastCall?.[1]).toMatchObject({ retry: THROTTLED_RETRY, signal: { aborted: true } });
    });
  });

  it('stores the other tabs when one has no records or cannot be parsed, and names that tab with the reason', async () => {
    const storesAllBut55 = async (reason: string) => {
      const runMutation = mutations();
      const failure = await handlerOf<Record<string, never>>(run)({ runMutation }, {}).catch((error: unknown) => error);
      expect(describeFailure(failure)).toMatchObject({ failedSources: ['Men Masters 55'], error: expect.stringContaining(reason) });
      expect(runMutation.mock.calls.map(([, args]) => args).find((args) => 'rows' in args)).toMatchObject({ rows: [{ ageCategory: 'Masters 50', weightClass: '94kg' }] });
    };
    (fetchText as jest.Mock).mockResolvedValueOnce(mockSheet).mockResolvedValueOnce('');
    await storesAllBut55('parsed 0 records (layout changed?)');

    const readable = parseUmwfSheet(mockSheet, 'Masters 50', 'Men');
    (fetchText as jest.Mock).mockResolvedValueOnce(mockSheet).mockResolvedValueOnce(mockSheet);
    (parseUmwfSheet as jest.Mock).mockReturnValueOnce(readable).mockImplementationOnce(() => { throw new Error('unreadable cell'); });
    await storesAllBut55('unreadable cell');
  });
});
