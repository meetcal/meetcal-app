import { fakeDb } from './support/fakeDb';
import { computeStats, previousBests, statsPreviousBestKeys, type PreviousBest } from '../convex/lib/clubStats';

type Row = Record<string, unknown>;

function result(name: string, meet: string, date: string, total: number | undefined, federation = 'USAW'): Row {
  return {
    name,
    nameKey: name.toLowerCase(),
    meet,
    date,
    total,
    federation,
    snatchBest: total === undefined ? undefined : Math.floor(total / 2),
    cjBest: total === undefined ? undefined : Math.ceil(total / 2),
  };
}

function athlete(name: string, club: string): Row {
  return { name, meet: 'Nationals', club, gender: 'F', weightClass: '71' };
}

const tables = {
  athletes: [athlete('Ann', 'North'), athlete('Bea', 'South'), athlete('Cat', 'North')],
  lifting_results: [
    result('Ann', 'Nationals', '2026-06-20', 200),
    result('Ann', 'Open', '2026-01-10', 190),
    result('Ann', 'Worlds', '2025-11-01', 210, 'BWL'),
    result('Bea', 'Nationals', '2026-06-20', 180),
    result('Bea', 'Open', '2026-01-10', undefined),
    result('Cat', 'Nationals', '2026-06-20', 150),
    result('Cat', 'Old', '2024-05-01', 0),
  ],
};

async function statsRows(known?: PreviousBest[], club?: string) {
  const { db } = fakeDb(tables);
  const query = jest.spyOn(db, 'query');
  const rows = (await computeStats({ db } as never, 'Nationals', club === undefined ? undefined : (entry) => entry.club === club, known)).rows;
  return { rows, resultReads: query.mock.calls.filter(([table]) => table === 'lifting_results').length };
}

async function everyPreviousBest() {
  const ctx = { db: fakeDb(tables).db } as never;
  return await previousBests(ctx, await statsPreviousBestKeys(ctx, 'Nationals'));
}

const readsBeyondTheMeet = async (known: PreviousBest[], club?: string) =>
  (await statsRows(known, club)).resultReads - (await statsRows(await everyPreviousBest(), club)).resultReads;

describe('stats previous bests', () => {
  it('read in batches beforehand give the same rows as reading them in the build', async () => {
    const assembled = await statsRows(await everyPreviousBest());
    expect(assembled.rows).toEqual((await statsRows()).rows);
    expect(assembled.resultReads).toBe(1);
    expect(Object.fromEntries(assembled.rows.map((row) => [row.name, row.previous_best]))).toEqual({
      Ann: 190,
      Bea: null,
      Cat: null,
    });
  });

  it('reads only the athletes missing from what was handed in', async () => {
    const known: PreviousBest[] = [{ key: 'ann', before: '2026-06-20', best: 190 }];
    expect(await readsBeyondTheMeet(known)).toBe(2);
    expect((await statsRows(known)).rows.find((row) => row.name === 'Bea')?.previous_best).toBeNull();
  });

  it('does not reuse a best handed in for another date', async () => {
    const stale: PreviousBest[] = [{ key: 'ann', before: '2026-01-10', best: 999 }];
    expect(await readsBeyondTheMeet(stale, 'North')).toBe(2);
    expect((await statsRows(stale, 'North')).rows.find((row) => row.name === 'Ann')?.previous_best).toBe(190);
  });
});
