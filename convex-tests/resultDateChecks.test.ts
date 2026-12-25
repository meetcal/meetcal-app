import { getFunctionName } from 'convex/server';
import { fakeMutationCtx, handlerOf } from './support/fakeDb';
import { JOBS } from '../convex/cronJobs';
import { eventDateOutliers, health, resultDatePage, resultDateProblems, suspectDateCounts } from '../convex/resultDateChecks';
import { describeFailure } from '../convex/lib/cronAlerts';
import { ACCEPTED_RESULT_DATES } from '../convex/lib/resultDateBaseline';
import { reviewResultDates, resultDateSource, type ResultDateProblem } from '../convex/lib/resultDateReview';
import type { EventDateOutliers, OutlierRow } from '../convex/lib/resultDates';

type Row = Record<string, unknown>;

beforeEach(() => jest.spyOn(console, 'log').mockImplementation(() => undefined));
afterEach(() => jest.restoreAllMocks());

const outlierRow = (date: string): OutlierRow => ({ id: `id-${date}` as OutlierRow['id'], name: 'Ann Lee', date, division: null, total: 100 });

const flaggedEvent = (eventId: string, meet: string, dates: readonly string[], unreadable: readonly string[] = []): EventDateOutliers => ({
  eventId,
  meet,
  rows: dates.length + unreadable.length,
  meetDates: null,
  meetRows: 0,
  clusters: dates.map((date) => ({ first: date, last: date, results: [outlierRow(date)] })),
  unreadable: unreadable.map(outlierRow),
});

const problem = (eventId: string, meet: string, rows: number, dates: number): ResultDateProblem => ({ eventId, meet, rows, dates, first: '2022-10-08', last: '2022-10-20' });

describe('reviewResultDates (#669)', () => {
  const accepted = {
    outliers: [
      { eventId: '1764', meet: 'Lakeville High School Open', flaggedRows: 2 },
      { eventId: '2926', meet: 'Moorestown Winter Open', flaggedRows: 3 },
      { eventId: '4000', meet: 'Huge Meet', flaggedRows: 5 },
    ],
    problems: [
      { eventId: '4579', meet: 'August online qualifier', dates: 10, rows: 20 },
      { eventId: '5053', meet: 'Austin Cup', dates: 6, rows: 6 },
    ],
  };

  it('passes the accepted events as they were reviewed', () => {
    const found = {
      events: [flaggedEvent('1764', 'Lakeville High School Open', ['2016-02-13', '2020-02-15']), flaggedEvent('2926', 'Moorestown Winter Open', ['2017-12-17', '2019-12-15'], ['-0001-11-30'])],
      unread: [{ eventId: '4000', meet: 'Huge Meet', error: 'more than 10000 results of one event' }],
    };
    const review = reviewResultDates(found, [problem('4579', 'August online qualifier', 20, 10), problem('5053', 'Austin Cup', 6, 6)], accepted);
    expect(review.cleared).toEqual([]);
    expect(review.failures.map((f) => f.source)).toEqual([resultDateSource('4000', 'Huge Meet')]);
  });

  it('fails on an event outside the accepted list, one that grew, and one it could not read', () => {
    const found = {
      events: [
        flaggedEvent('1764', 'Lakeville High School Open', ['2016-02-13', '2020-02-15', '2021-02-13']),
        flaggedEvent('6706', 'Wicked Wintah Warmah', ['2024-05-11', '2025-01-18']),
        flaggedEvent('1764', 'Lakeville Open', ['2016-02-13', '2020-02-15']),
      ],
      unread: [{ eventId: '9000', meet: 'Bigger Meet', error: 'more than 10000 results of one event' }],
    };
    const { failures } = reviewResultDates(found, [problem('4579', 'August online qualifier', 21, 10), problem('5053', 'Austin Cup', 6, 7), problem('5100', 'Iowa State', 29, 29)], accepted);
    expect(failures).toEqual([
      { source: 'result dates: 9000 Bigger Meet', error: 'could not be checked: more than 10000 results of one event' },
      { source: 'result dates: 1764 Lakeville High School Open', error: 'results dated away from the meet grew from 2 to 3 (2016-02-13 to 2021-02-13)' },
      { source: 'result dates: 6706 Wicked Wintah Warmah', error: '2 results dated away from the meet (2024-05-11 to 2025-01-18), not in the accepted list' },
      { source: 'result dates: 1764 Lakeville Open', error: '2 results dated away from the meet (2016-02-13 to 2020-02-15), not in the accepted list' },
      { source: 'result dates: 4579 August online qualifier', error: 'about one date per lifter grew from 20 results on 10 dates to 21 results on 10 dates, 2022-10-08 to 2022-10-20' },
      { source: 'result dates: 5053 Austin Cup', error: 'about one date per lifter grew from 6 results on 6 dates to 6 results on 7 dates, 2022-10-08 to 2022-10-20' },
      { source: 'result dates: 5100 Iowa State', error: 'about one date per lifter (29 results on 29 dates, 2022-10-08 to 2022-10-20), not in the accepted list' },
    ]);
  });

  it('only logs an accepted event that shrank or is no longer flagged', () => {
    const found = { events: [flaggedEvent('1764', 'Lakeville High School Open', ['2016-02-13'])], unread: [] };
    const review = reviewResultDates(found, [problem('4579', 'August online qualifier', 19, 9)], accepted);
    expect(review.failures).toEqual([]);
    expect(review.cleared).toEqual([
      'result dates: 1764 Lakeville High School Open: results dated away from the meet fell from 2 to 1',
      'result dates: 2926 Moorestown Winter Open: no longer dated away from the meet',
      'result dates: 4000 Huge Meet: no longer dated away from the meet',
      'result dates: 4579 August online qualifier: about one date per lifter fell to 19 results on 9 dates, 2022-10-08 to 2022-10-20',
      'result dates: 5053 Austin Cup: no longer about one date per lifter',
    ]);
  });

  it('keeps one entry per event in the accepted list', () => {
    for (const list of [ACCEPTED_RESULT_DATES.outliers, ACCEPTED_RESULT_DATES.problems]) {
      const keys = list.map(({ eventId, meet }) => JSON.stringify([eventId, meet]));
      expect(new Set(keys).size).toBe(keys.length);
    }
    expect(ACCEPTED_RESULT_DATES.outliers.every((entry) => entry.flaggedRows > 0)).toBe(true);
    expect(ACCEPTED_RESULT_DATES.problems.filter((entry) => !suspectDateCounts(entry.dates, entry.rows))).toEqual([]);
  });
});

describe('result-date-health job (#669)', () => {
  const result = (name: string, eventId: string, meet: string, date: string): Row => ({
    eventId,
    meet,
    date,
    name,
    nameKey: name.toLowerCase(),
    age: "Open Men's 89kg",
    total: 150,
    adaptive: false,
    federation: 'USAW',
  });
  const actionCtx = (store: ReturnType<typeof fakeMutationCtx>) => {
    const queries: Record<string, unknown> = { 'resultDateChecks:resultDatePage': resultDatePage, 'resultDateChecks:eventDateOutliers': eventDateOutliers };
    return { runQuery: (ref: unknown, args: unknown) => handlerOf(queries[getFunctionName(ref as never)])(store.ctx, args) };
  };
  const [onaga] = ACCEPTED_RESULT_DATES.outliers;

  it('runs weekly through the cron alerts', () => {
    const spec = JOBS['result-date-health'];
    expect(spec?.schedule).toBe('30 8 * * 1');
    expect(spec?.run.kind === 'action' && getFunctionName(spec.run.fn)).toBe('resultDateChecks:health');
  });

  it('passes when every flagged event is accepted, logging what was fixed since', async () => {
    expect(onaga).toBeDefined();
    const store = fakeMutationCtx({
      lifting_results: [result('Ann Lee', onaga!.eventId, onaga!.meet, '2015-12-26'), result('Bo Kim', onaga!.eventId, onaga!.meet, '2019-12-28'), result('Cy Day', '7000', 'Fresh Meet', '2025-08-16')],
    });
    expect(await handlerOf<Record<string, never>, unknown>(health)(actionCtx(store), {})).toEqual({ outliers: 1, problems: 0 });
    expect(jest.mocked(console.log).mock.calls.flat().join('\n')).toContain(`${resultDateSource(onaga!.eventId, onaga!.meet)}: results dated away from the meet fell from ${onaga!.flaggedRows} to 2`);
  });

  it('fails with one source per new finding, so the cron alert names each event once', async () => {
    const store = fakeMutationCtx({
      lifting_results: [
        result('Ann Lee', '6706', 'Wicked Wintah Warmah', '2025-01-18'),
        result('Bo Kim', '6706', 'Wicked Wintah Warmah', '2024-05-11'),
        ...['2022-10-08', '2022-10-09', '2022-10-10', '2022-10-11', '2022-10-12'].map((date, i) => result(`L${i}`, '9100', 'Birthday Meet', date)),
      ],
    });
    const failure = await handlerOf<Record<string, never>, unknown>(health)(actionCtx(store), {}).catch((error: unknown) => error);
    const described = describeFailure(failure);
    expect(described.failedSources).toEqual([resultDateSource('6706', 'Wicked Wintah Warmah'), resultDateSource('9100', 'Birthday Meet')]);
    expect(described.error).toContain('result-date-health: 2 result-date findings need review');
  });

  it('reads every page, adding up an event split across two, and fails when a page cannot be read', async () => {
    const pages = [
      { groups: [{ eventId: '1', meet: 'Split', dates: { '2024-01-01': 1, '2024-01-02': 1, '2024-01-03': 1 } }], cursor: 'page-2', isDone: false },
      { groups: [{ eventId: '1', meet: 'Split', dates: { '2024-01-03': 1, '2024-01-04': 1, '2024-01-05': 1 } }], cursor: 'end', isDone: true },
    ];
    const runQuery = jest.fn(async (_ref: unknown, { cursor }: { cursor: string | null }) => pages[cursor === null ? 0 : 1]);
    expect(await handlerOf<Record<string, never>, unknown>(resultDateProblems)({ runQuery }, {})).toEqual([{ eventId: '1', meet: 'Split', rows: 6, dates: 5, first: '2024-01-01', last: '2024-01-05' }]);
    expect(runQuery.mock.calls.map(([, args]) => args.cursor)).toEqual([null, 'page-2']);
    const lost = new Error('page is gone');
    runQuery.mockImplementation(async (_ref, { cursor }) => (cursor === null ? pages[0] : Promise.reject(lost)));
    await expect(handlerOf(health)({ runQuery }, {})).rejects.toBe(lost);
  });
});
