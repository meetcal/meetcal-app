import { linkFor, soleLifterIds, type LifterFacts, type SourceResult } from '../convex/lib/lifters';

const usaw: LifterFacts = { athleteId: '20730', gender: 'Women', birthYear: 1990 };
const british: LifterFacts = { athleteId: 'bwl-150', gender: 'Women', birthYear: 1990 };

const lifted = { date: '2026-05-02', meet: 'Spring Open', age: "Women's Senior 71Kg", total: 200, snatchBest: 90, cjBest: 110 };

const row = (federation: string, extra: Partial<typeof lifted> = {}) => ({ ...lifted, federation, ...extra });

const source = (extra: Partial<SourceResult> = {}): SourceResult => ({ ...lifted, ...extra });

describe('linking a result only to lifters of its own federation', () => {
  it("links a BWL result to the BWL lifter whose history holds it, even when a USAW lifter's history holds the same lift", () => {
    const histories = new Map([
      ['20730', [source()]],
      ['bwl-150', [source()]],
    ]);
    expect(linkFor(row('BWL'), [usaw, british], histories)).toEqual({ lifterId: 'bwl-150', lifterMatch: 'history' });
  });

  it("leaves a BWL result unlinked when only a USAW lifter's history holds it", () => {
    const histories = new Map([['20730', [source()]]]);
    expect(linkFor(row('BWL'), [usaw, british], histories)).toBeNull();
    expect(linkFor(row('BWL'), [usaw], histories)).toBeNull();
  });

  it('never links a USAW result to a BWL lifter, whatever their history holds', () => {
    const histories = new Map([['bwl-150', [source({ age: "Open Women's 71kg" })]]]);
    expect(linkFor(row('USAW', { age: "Open Women's 71kg" }), [british], histories)).toBeNull();
    expect(linkFor(row('USAW', { age: "Open Women's 71kg" }), [usaw, british], new Map([['20730', [source({ age: "Open Women's 71kg" })]], ...histories]))).toEqual({
      lifterId: '20730',
      lifterMatch: 'history',
    });
  });

  it('fits a result of a federation with no Sport80 site only to USAW lifters', () => {
    const masters = row('USAMW', { age: "Women's Masters (35-39) 71kg", date: '2026-05-02' });
    expect(linkFor(masters, [british], null)).toBeNull();
    expect(linkFor(masters, [usaw, british], null)).toEqual({ lifterId: '20730', lifterMatch: 'fit' });
  });
});

describe('the sole lifter of a name, per federation', () => {
  const usawRow = { age: "Open Women's 71kg", date: '2026-06-01', federation: 'USAW' };
  const britishRow = { age: "Women's Senior 71Kg", date: '2026-06-01', federation: 'BWL' };

  it("marks an unlinked BWL result with the name's only BWL lifter, and leaves a USAW result unmarked by them", () => {
    expect(soleLifterIds([britishRow, usawRow, britishRow], ['bwl-150', undefined, undefined], [usaw, british])).toEqual([undefined, undefined, 'bwl-150']);
  });

  it("counts a USAW lifter and a BWL lifter of one name as each federation's sole lifter, not as two lifters", () => {
    expect(soleLifterIds([usawRow, britishRow, usawRow, britishRow], ['20730', 'bwl-150', undefined, undefined], [usaw, british])).toEqual([
      undefined,
      undefined,
      '20730',
      'bwl-150',
    ]);
  });

  it('marks no one when two BWL lifters share the name', () => {
    const other: LifterFacts = { athleteId: 'bwl-151', gender: 'Women', birthYear: 1991 };
    expect(soleLifterIds([britishRow, britishRow, britishRow], ['bwl-150', 'bwl-151', undefined], [british, other])).toEqual([undefined, undefined, undefined]);
  });
});
