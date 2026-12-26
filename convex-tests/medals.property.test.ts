import * as fc from 'fast-check';
import { liftKey, rankOf, ranksOf } from '../convex/lib/medals';

const lift = fc.record({
  snatchBest: fc.integer({ min: -1, max: 5 }),
  cjBest: fc.integer({ min: -1, max: 5 }),
  cj1: fc.integer({ min: -1, max: 5 }),
  cj2: fc.integer({ min: -1, max: 5 }),
  bodyWeight: fc.option(fc.integer({ min: 61, max: 65 }), { nil: undefined }),
  date: fc.constantFrom('2016-12-31', '2017-01-01'),
});

it('places each lifter behind everyone who beats them, including ties and the bodyweight rule change', () => {
  fc.assert(fc.property(fc.array(lift, { maxLength: 60 }), (entries) => {
    for (const era of ['2016-12-31', '2017-01-01', null]) {
      const rows = entries.map((entry) => ({ ...entry, date: era ?? entry.date, total: entry.snatchBest + entry.cjBest }));
      for (const event of ['snatch', 'cj', 'total'] as const) {
        const keys = rows.map((row) => liftKey(row, event));
        expect(ranksOf(keys)).toEqual(keys.map((key) => rankOf(key, keys)));
      }
    }
  }));
});
