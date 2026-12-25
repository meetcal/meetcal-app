import * as fc from 'fast-check';

import { itemAt } from '../convex/lib/json';
import { normalizeName } from '../convex/lib/names';
import { result, timelineWorld } from './support/timelineWorld';

const DAY_MS = 86_400_000;
const START = Date.UTC(2027, 11, 20, 5);
const MAX_AGE_DAYS = 4 * 365;

const ROSTER = ['Ann Lee', 'ann  lee', 'Bo Diaz', 'Zoë Adams', 'Dee Park'];
const LIFTERS = [...ROSTER, 'Zoe\u0308 Adams', 'Eli Fox'];

const daysAgo = fc.nat({ max: MAX_AGE_DAYS });
const lift = fc.option(fc.integer({ min: -120, max: 160 }), { nil: undefined });
const federation = fc.constantFrom('USAW', 'USAMW', 'BWL', 'WCH', undefined);

const write = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant('add' as const),
      name: fc.constantFrom(...LIFTERS),
      daysAgo,
      values: fc.record({ federation, snatch1: lift, snatch2: lift, cj1: lift, snatchBest: fc.nat({ max: 160 }), cjBest: fc.option(fc.nat({ max: 200 }), { nil: undefined }) }),
    }),
  },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('delete' as const), at: fc.nat() }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('correct' as const), at: fc.nat(), total: fc.nat({ max: 360 }) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('redate' as const), at: fc.nat(), daysAgo }) },
);
type Write = typeof write extends fc.Arbitrary<infer T> ? T : never;

const refresh = fc.record({
  writes: fc.array(write, { minLength: 1, maxLength: 4 }),
  daysLater: fc.oneof(fc.constant(0), fc.nat({ max: 40 }), fc.nat({ max: 1500 })),
});

const dateDaysAgo = (days: number) => new Date(Date.now() - days * DAY_MS).toISOString().slice(0, 10);

async function applyWrite({ fake }: ReturnType<typeof timelineWorld>, change: Write): Promise<string | null> {
  if (change.kind === 'add') {
    await fake.db.insert('lifting_results', result(change.name, dateDaysAgo(change.daysAgo), 200, change.values));
    return normalizeName(change.name);
  }
  const rows = fake.docs('lifting_results');
  if (rows.length === 0) return null;
  const row = itemAt(rows, change.at % rows.length);
  if (change.kind === 'delete') await fake.db.delete(row._id);
  else await fake.db.patch(row._id, change.kind === 'correct' ? { total: change.total } : { date: dateDaysAgo(change.daysAgo) });
  return String(row.nameKey);
}

beforeEach(() => jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate', 'setTimeout', 'clearTimeout'] }));
afterEach(() => jest.useRealTimers());

describe('timelines rebuilt for the changed entrants (property)', () => {
  it('equal a full build after every refresh, however far the date has moved', async () => {
    const rosterKeys = new Set(ROSTER.map(normalizeName));
    await fc.assert(
      fc.asyncProperty(fc.array(refresh, { minLength: 1, maxLength: 12 }), async (refreshes) => {
        jest.setSystemTime(START);
        const world = timelineWorld(ROSTER);
        await world.build();
        for (const { writes, daysLater } of refreshes) {
          const changed = new Set<string>();
          for (const change of writes) {
            const key = await applyWrite(world, change);
            if (key !== null && rosterKeys.has(key)) changed.add(key);
          }
          jest.setSystemTime(Date.now() + daysLater * DAY_MS);
          if (changed.size === 0) continue;
          await world.build([...changed]);
          expect(await world.stored()).toEqual(await world.builtInFull());
        }
      }),
    );
  });
});
