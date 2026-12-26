import * as fc from 'fast-check';

import { clubStats, computeStats, currentStats, statsViewItems, wsoStats } from '../convex/lib/clubStats';
import { fakeDb } from './support/fakeDb';

const CLUBS = ['Club X', 'Club Y'];
const WSOS = ['Ohio', 'Texas'];
const CLASSES = ['81', '89', '96'];
const LIFTER_OF_NUMBER: Record<string, string> = { 57: 'L1', 59: 'L1', 58: 'L2' };

const entry = fc.record({
  club: fc.constantFrom(...CLUBS),
  wso: fc.constantFrom(...WSOS, undefined),
  weightClass: fc.constantFrom(...CLASSES),
  memberId: fc.constantFrom('57', '58', '59', undefined),
});

const TOTALS = { L1: [300, 290], L2: [260, 250], unlinked: [220, 210] };

const published = fc
  .record({
    owner: fc.constantFrom('L1' as const, 'L2' as const, 'unlinked' as const),
    sheet: fc.constantFrom(0, 1),
    age: fc.constantFrom("Open Men's 81kg", "Open Men's 89kg", "Open Men's 96kg", 'Masters', 'Open'),
  })
  .map(({ owner, sheet, age }) => ({ age, total: TOTALS[owner][sheet] ?? 0, lifterId: owner === 'unlinked' ? undefined : owner }));

const field = fc.record({
  entries: fc.array(entry, { minLength: 1, maxLength: 4 }),
  results: fc.uniqueArray(published, { minLength: 1, maxLength: 5, selector: ({ age, total }) => `${age}:${total}` }),
});
type Field = typeof field extends fc.Arbitrary<infer T> ? T : never;

async function reportsOf({ entries, results }: Field) {
  const athletes = entries.map((each) => ({ ...each, name: 'John Smith', meet: 'Open', gender: 'M', entryTotal: 0 }));
  const tables = {
    athletes,
    lifting_results: results.map((each) => ({ ...each, name: 'John Smith', nameKey: 'john smith', meet: 'Open', date: '2026-06-20', snatchBest: each.total - 160, cjBest: 160, federation: 'USAW' })),
    lifter_memberships: Object.entries(LIFTER_OF_NUMBER).map(([membership, athleteId]) => ({ membership, athleteId })),
    lifter_names: ['L1', 'L2'].map((athleteId) => ({ nameKey: 'john smith', athleteId })),
  };
  const { rows } = await computeStats({ db: fakeDb(tables).db } as never, 'Open');
  const inEveryGroup = (from: typeof rows) => ({
    clubs: CLUBS.map((club) => clubStats(from, club, 1)),
    wsos: WSOS.map((wso) => wsoStats(from, athletes, wso)),
  });
  return { ...inEveryGroup(rows), stored: inEveryGroup(currentStats(JSON.parse(JSON.stringify(statsViewItems(rows, []))))?.rows ?? []) };
}

const totalsIn = (report: { athlete_results: { total: number }[] }) => report.athlete_results.map(({ total }) => total);

it('lists one performance at most once in each club and WSO report', () =>
  fc.assert(
    fc.asyncProperty(field, async (meet) => {
      const { clubs, wsos } = await reportsOf(meet);
      for (const report of [...clubs, ...wsos]) expect(totalsIn(report)).toHaveLength(new Set(totalsIn(report)).size);
    }),
  ));

it('answers from a stored view as it does live', () =>
  fc.assert(
    fc.asyncProperty(field, async (meet) => {
      const { stored, ...live } = await reportsOf(meet);
      expect(stored).toEqual(live);
    }),
  ));

it("lists a linked lifter in every group that entered them in the class of their result, with that result or a better one", () =>
  fc.assert(
    fc.asyncProperty(field, async (meet) => {
      const { clubs, wsos } = await reportsOf(meet);
      for (const { age, total, lifterId } of meet.results) {
        if (lifterId === undefined) continue;
        const theirs: readonly number[] = TOTALS[lifterId];
        const holdsIt = (totals: number[]) => totals.some((listed) => theirs.includes(listed) && listed >= total);
        for (const { club, wso, weightClass, memberId } of meet.entries) {
          if (memberId === undefined || LIFTER_OF_NUMBER[memberId] !== lifterId || !age.includes(weightClass)) continue;
          expect(holdsIt(totalsIn(clubs[CLUBS.indexOf(club)] ?? { athlete_results: [] }))).toBe(true);
          if (wso !== undefined) expect(holdsIt(totalsIn(wsos[WSOS.indexOf(wso)] ?? { athlete_results: [] }))).toBe(true);
        }
      }
    }),
  ));
