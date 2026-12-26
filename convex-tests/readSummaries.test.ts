import { HISTORY_READY, readSummaries, summaryOf } from '../convex/lib/history';
import { toApiLiftingResult } from '../convex/lib/results';
import { fakeDb } from './support/fakeDb';

type Row = Record<string, unknown>;

const READY = [{ table: HISTORY_READY, version: 1 }];

const result = (total: number): Row => ({ name: 'Ann Lee', nameKey: 'ann lee', meet: 'Spring', eventId: '1', date: '2026-03-01', federation: 'USAW', adaptive: false, snatchBest: 80, cjBest: 100, total });

const historyOf = (total: number): Row => ({ nameKey: 'ann lee', json: JSON.stringify([toApiLiftingResult(result(total) as never)]) });

const summaryDocOf = (total: number): Row => ({ nameKey: 'ann lee', ...summaryOf([toApiLiftingResult(result(total) as never)]) });

async function totalsRead(tables: Record<string, Row[]>) {
  const summary = (await readSummaries({ db: fakeDb(tables).db } as never, ['ann lee'])).get('ann lee');
  return { marks: summary?.marks.map(([, , , total]) => total), latest: summary?.latest.map((row) => row.total) };
}

describe('readSummaries', () => {
  it('reads the stored summary once histories are ready', async () => {
    expect(await totalsRead({ data_versions: READY, athlete_summary: [summaryDocOf(1)], athlete_history: [historyOf(2)], lifting_results: [result(3)] })).toEqual({ marks: [1], latest: [1] });
  });

  it('summarizes the stored history of an athlete with no summary', async () => {
    expect(await totalsRead({ data_versions: READY, athlete_history: [historyOf(2)], lifting_results: [result(3)] })).toEqual({ marks: [2], latest: [2] });
  });

  it('summarizes the results themselves, not a stale summary or history, until histories are ready', async () => {
    expect(await totalsRead({ athlete_summary: [summaryDocOf(1)], athlete_history: [historyOf(2)], lifting_results: [result(3)] })).toEqual({ marks: [3], latest: [3] });
  });

  it('answers an athlete with no results with an empty summary', async () => {
    expect(await totalsRead({ data_versions: READY })).toEqual({ marks: [], latest: [] });
  });
});

it('checks older summaries against history before giving a name-only best', async () => {
  const nameKey = 'ann lee';
  const latest = toApiLiftingResult({ ...result(200), lifterId: 'a' } as never);
  const other = { ...latest, date: '2026-02-01', lifter_id: 'b', total: 210 };
  const marks = JSON.stringify([[latest.date, 80, 120, 200], [other.date, 100, 110, 210]]);
  const { db, reads } = fakeDb({
    data_versions: READY,
    athlete_history: [{ nameKey, json: JSON.stringify([latest, other]) }],
    athlete_summary: [{ nameKey, latest: JSON.stringify([latest]), marks }],
  });
  const forSearch = await readSummaries({ db } as never, [nameKey], 'latest');
  expect(forSearch.get(nameKey)?.latest).toEqual([latest]);
  expect(reads.count).toBe(2);
  const forBests = await readSummaries({ db } as never, [nameKey]);
  expect(forBests.get(nameKey)).toMatchObject({ latest: [latest], marks: [], sharedName: true });
});
