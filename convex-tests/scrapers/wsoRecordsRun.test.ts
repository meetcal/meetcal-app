import * as Effect from 'effect/Effect';
import { syncWsoSources, type WsoSource } from '../../convex/scrapers/lib/regionalRecords';
import { recordClass } from '../../convex/scrapers/lib/recordClass';
import { describeFailure } from '../../convex/lib/cronAlerts';
import { requested } from '../../convex/scrapers/lib/http';
import { parsing, runScraper, storing } from '../../convex/scrapers/lib/sourceError';
import { NOT_REACHED, OUT_OF_TIME, runBudget } from '../../convex/scrapers/lib/budget';

const record = (wso: string) =>
  recordClass({ wso, ageCategory: 'Senior', gender: 'Men', weightClass: '94kg' }, { snatch: { value: 100 }, cj: { value: 120 }, total: { value: 220 } });
const stored = () => {
  const wsos: string[] = [];
  return { wsos, store: (wso: string) => Effect.sync(() => (wsos.push(wso), { inserted: 1 })) };
};
const failure = (run: Promise<unknown>) => run.then(() => ({ error: '', failedSources: [] as string[], failures: [] as ReturnType<typeof describeFailure>['failures'] }), (error: unknown) => ({ failedSources: [], ...describeFailure(error) }));

beforeEach(() => jest.spyOn(console, 'error').mockImplementation(() => {}));
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe("the WSO records run's time budget (#574)", () => {
  it('stores the WSOs it reached and fails naming the ones it did not', async () => {
    let now = 0;
    const sources: WsoSource[] = ['Georgia', 'Florida', 'Ohio'].map((wso) => ({
      wso,
      scrape: Effect.sync(() => {
        now += 400;
        return [record(wso)];
      }),
    }));
    const { wsos, store } = stored();
    const { error, failedSources, failures } = await failure(runScraper(syncWsoSources(sources, { budget: runBudget({ budgetMs: 700, hardStopMs: 900, now: () => now }), dryRun: false, store })));
    expect(wsos).toEqual(['Georgia', 'Florida']);
    expect(failedSources).toEqual(['Ohio']);
    expect(error).toContain(`Ohio: ${NOT_REACHED}`);
    expect(failures).toEqual([{ source: 'Ohio', error: NOT_REACHED, notReached: true }]);
  });

  it('stops waiting for a WSO still reading at the hard stop, cancels its request and stores nothing for it', async () => {
    jest.useFakeTimers();
    let request: AbortSignal | undefined;
    const sources: WsoSource[] = [
      { wso: 'Georgia', scrape: requested((signal) => ((request = signal), new Promise(() => {}))) },
      { wso: 'Florida', scrape: Effect.succeed([record('Florida')]) },
    ];
    const { wsos, store } = stored();
    const run = failure(runScraper(syncWsoSources(sources, { budget: runBudget({ budgetMs: 700, hardStopMs: 900 }), dryRun: false, store })));
    await jest.advanceTimersByTimeAsync(900);
    const { error } = await run;
    expect(error).toContain(`Georgia: ${OUT_OF_TIME}`);
    expect(error).toContain(`Florida: ${NOT_REACHED}`);
    expect(request?.aborted).toBe(true);
    expect(wsos).toEqual([]);
  });

  it('reports unreached WSOs without failing a dry run, and stores nothing', async () => {
    let now = 0;
    const sources: WsoSource[] = ['Georgia', 'Florida'].map((wso) => ({ wso, scrape: Effect.sync(() => ((now += 800), [record(wso)])) }));
    const { wsos, store } = stored();
    const results = await runScraper(syncWsoSources(sources, { budget: runBudget({ budgetMs: 700, hardStopMs: 900, now: () => now }), dryRun: true, store }));
    expect(results.map((result) => result.error)).toEqual([undefined, NOT_REACHED]);
    expect(wsos).toEqual([]);
  });
});

describe('one WSO failing', () => {
  const broken = (wso: string, message: string): WsoSource => ({ wso, scrape: parsing(() => { throw new Error(message); }) });
  const sources: WsoSource[] = [broken('Georgia', 'the header row moved'), { wso: 'Ohio', scrape: Effect.succeed([]) }, { wso: 'Florida', scrape: Effect.succeed([record('Florida')]) }];

  it('leaves the others stored, and names each failure in the log and the error', async () => {
    const { wsos, store } = stored();
    const { error, failures } = await failure(runScraper(syncWsoSources(sources, { budget: runBudget(), dryRun: false, store })));
    expect(wsos).toEqual(['Florida']);
    expect(error).toContain('Georgia: the header row moved');
    expect(failures?.map(({ source }) => source)).toEqual(['Georgia', 'Ohio']);
    expect(jest.mocked(console.error).mock.calls).toEqual([
      ['wso records (Georgia): the header row moved'],
      ['wso records (Ohio): parsed 0 records (source layout changed?)'],
    ]);
  });

  it('answers a dry run with each failure and stores nothing', async () => {
    const { wsos, store } = stored();
    const results = await runScraper(syncWsoSources(sources, { budget: runBudget(), dryRun: true, store }));
    expect(results.map(({ wso, records, error }) => [wso, records.length, error])).toEqual([
      ['Georgia', 0, 'the header row moved'],
      ['Ohio', 0, 'parsed 0 records (source layout changed?)'],
      ['Florida', 1, undefined],
    ]);
    expect(wsos).toEqual([]);
  });

  it('fails naming a WSO whose records cannot be stored', async () => {
    const refused = () => storing(() => Promise.reject(new Error('would drop 9 of 10')));
    const { failures } = await failure(runScraper(syncWsoSources([{ wso: 'Florida', scrape: Effect.succeed([record('Florida')]) }], { budget: runBudget(), dryRun: false, store: refused })));
    expect(failures).toEqual([expect.objectContaining({ source: 'Florida', error: 'would drop 9 of 10' })]);
  });
});
