import { clubKey } from '../convex/lib/clubs';
import { clubAthleteCount, clubAthleteCounts, sameLifterRows } from '../convex/lib/clubStats';
import { ownerOfResult, type LinkedMember } from '../convex/lib/elite';
import { addBests, pruneBests, rankBests, type Candidate, type RankedFields } from '../convex/lib/leaderboard';
import { countedKey, countedLifterOf, countedRowKey, hasNamesakes, soleLifter, soleLiftersAmong } from '../convex/lib/lifterKeys';
import { entriesOfLifter } from '../convex/lib/lifterEntries';
import { soleLifterIds } from '../convex/lib/lifters';
import { performanceIndexes } from '../convex/lib/performances';
import { bestTotalPerAthlete } from '../convex/lib/referenceData';

function ranked(name: string, total: number, lifter?: string, sole?: string, date = '2026-03-01'): RankedFields {
  return {
    federation: 'USAW',
    meet: 'Open',
    date,
    name,
    age: "Open Men's 89kg",
    body_weight: 88,
    snatch1: 0,
    snatch2: 0,
    snatch3: 0,
    snatch_best: Math.floor(total * 0.45),
    cj1: 0,
    cj2: 0,
    cj3: 0,
    cj_best: total - Math.floor(total * 0.45),
    total,
    adaptive: false,
    ...(lifter === undefined ? {} : { lifter_id: lifter }),
    ...(sole === undefined ? {} : { sole_lifter_id: sole }),
  };
}

describe('the key each result counts under', () => {
  it('is the lifter when linked, the sole lifter it is marked with when not, else the name', () => {
    expect(countedKey('L1', 'john smith')).toBe('lifter:L1');
    expect(countedKey(null, 'john smith')).toBe('name:john smith');
    expect(countedLifterOf({ sole_lifter_id: 'L1' })).toBe('L1');
    expect(countedLifterOf({ lifter_id: 'L2', sole_lifter_id: 'L1' })).toBe('L2');
    expect(countedRowKey({ name: 'John  SMITH' })).toBe('name:john smith');
    expect(countedRowKey({ name: 'John Smith', sole_lifter_id: 'L1' })).toBe('lifter:L1');
  });

  it('names a history’s only lifter, and none for no lifter or several', () => {
    expect(soleLifter([{ lifter_id: 'L1' }, {}, { sole_lifter_id: 'L1' }])).toBe('L1');
    expect(soleLifter([{}, {}])).toBeNull();
    expect(soleLifter([{ lifter_id: 'L1' }, { lifter_id: 'L2' }])).toBeNull();
  });

  it('names each name’s only lifter among the rows at hand', () => {
    const rows = [{ name: 'Ada Lee', lifter_id: 'L1' }, { name: 'ada lee' }, { name: 'Jo Day', lifter_id: 'L2' }, { name: 'Jo Day', lifter_id: 'L3' }, { name: 'Bo' }, { name: 'Cy', sole_lifter_id: 'L4' }];
    expect([...soleLiftersAmong(rows)]).toEqual([['ada lee', 'L1'], ['cy', 'L4']]);
  });
});

describe('a shared name', () => {
  it('has two counted lifters; one lifter’s own unlinked and marked results are not a second person', () => {
    const own = [{ lifter_id: 'L1' }, { sole_lifter_id: 'L1' }, {}];
    expect(hasNamesakes(own)).toBe(false);
    expect(hasNamesakes([{}, {}])).toBe(false);
    expect(hasNamesakes([...own, { lifter_id: 'L2' }])).toBe(true);
  });

  it('counts a result once whether or not each copy is linked or states a body weight', () => {
    const lift = { name: 'Ada Lee', meet: 'Open', date: '2026-01-02', snatch1: 80, snatch2: 0, snatch3: 0, snatch_best: 80, cj1: 100, cj2: 0, cj3: 0, cj_best: 100, total: 180 };
    expect(performanceIndexes([{ ...lift, lifter_id: 'L1' }, lift, { ...lift, sole_lifter_id: 'L1' }])).toEqual([0, 0, 0]);
    expect(performanceIndexes([{ ...lift, lifter_id: 'L1' }, { ...lift, lifter_id: 'L2' }])).toEqual([0, 1]);
    const weighed = [{ ...lift, body_weight: 62 }, { ...lift, body_weight: 0 }];
    expect(performanceIndexes(weighed)).toEqual([0, 0]);
  });
});

describe('the sole lifter an unlinked result is marked with', () => {
  const lifter = { athleteId: 'L1', gender: 'Women', birthYear: 1990 };

  it('is the name’s only linked lifter, when the result’s division fits their gender and age', () => {
    const rows = [
      { age: "Open Women's 71kg", date: '2024-03-01' },
      { age: "Open Women's 71kg", date: '2024-06-01' },
      { age: "Open Men's 89kg", date: '2024-06-01' },
      { age: "Women's Masters (55-59) 71kg", date: '2024-06-01' },
      { age: "Women's 13 Under Age Group 49kg", date: '2024-06-01' },
    ];
    expect(soleLifterIds(rows, ['L1', undefined, undefined, undefined, undefined], [lifter])).toEqual([undefined, 'L1', undefined, undefined, undefined]);
  });

  it('is no one when the name’s rows hold no lifter, or a lifter no longer of the name', () => {
    const rows = [{ age: "Open Women's 71kg", date: '2024-03-01' }, { age: "Open Women's 71kg", date: '2024-04-01' }, { age: "Open Women's 71kg", date: '2024-06-01' }];
    expect(soleLifterIds(rows, [undefined, undefined, undefined], [lifter])).toEqual([undefined, undefined, undefined]);
    expect(soleLifterIds(rows, ['L3', undefined, undefined], [lifter])).toEqual([undefined, undefined, undefined]);
  });
});

describe('the leaderboard by lifter', () => {
  const filters = {};

  it('prunes by each athlete’s best, a marked row counting under its sole lifter', () => {
    const rows = [ranked('Ada Lee', 300, 'L1'), ranked('Ada Fox', 290, undefined, 'L1'), ranked('Bo Day', 280, 'L2'), ranked('Cy Fox', 270, 'L3'), ranked('Di Ray', 260, 'L4')];
    const best = new Map<string, Candidate>();
    addBests(best, rows, 'total', filters);
    pruneBests(best, 3);
    expect(rankBests(best.values(), 3).map(({ row }) => row.name)).toEqual(['Ada Lee', 'Bo Day', 'Cy Fox']);
    expect([...best.values()].map(({ row }) => row.name)).not.toContain('Di Ray');
  });
});

describe('the national rankings by lifter', () => {
  it('ranks two lifters of one name apart, and joins a marked unlinked total to its sole lifter', () => {
    const rows = [
      { name: 'John Smith', total: 300, lifter_id: 'L1' },
      { name: 'John Smith', total: 280, lifter_id: 'L2' },
      { name: 'Ada Lee', total: 200, lifter_id: 'L3' },
      { name: 'ada lee', total: 210, sole_lifter_id: 'L3' },
      { name: 'Ada Lee', total: 190 },
    ];
    expect(bestTotalPerAthlete(rows).map(({ name, total }) => [name, total])).toEqual([
      ['John Smith', 300],
      ['John Smith', 280],
      ['ada lee', 210],
      ['Ada Lee', 190],
    ]);
  });
});

describe('WSO elite results by lifter', () => {
  const member = (memberKey: string, lifter: string | null): LinkedMember => ({
    memberKey,
    lifter,
    member: { name: 'John Smith', wso: 'Carolina', gender: 'Men', birthYear: 1990 },
  });

  it('gives a linked result to the member of that lifter, and no one when the lifter is not a member', () => {
    const members = [member('M1', 'L1'), member('M2', 'L2')];
    expect(ownerOfResult(members, { lifter_id: 'L2' }, null, true)?.memberKey).toBe('M2');
    expect(ownerOfResult(members, { lifter_id: 'L9' }, null, true)).toBeNull();
  });

  it('gives an unlinked result to the sole lifter it is marked with, else to a member with no known lifter', () => {
    expect(ownerOfResult([member('M1', 'L1')], { sole_lifter_id: 'L1' }, 'L1', true)?.memberKey).toBe('M1');
    expect(ownerOfResult([member('M1', 'L1')], {}, 'L1', true)).toBeNull();
    expect(ownerOfResult([member('M1', null)], { lifter_id: 'L1' }, 'L1', true)?.memberKey).toBe('M1');
    expect(ownerOfResult([member('M1', 'L1'), member('M2', null)], {}, null, true)?.memberKey).toBe('M2');
    expect(ownerOfResult([member('M1', 'L1')], {}, null, true)).toBeNull();
  });
});

describe('meet stats by lifter', () => {
  const lifterOf = (entry: { lifter: string | null }) => entry.lifter;

  it('joins a linked result to its own lifter’s roster entries, else to entries with no known lifter', () => {
    const own = { lifter: 'L1' };
    const other = { lifter: 'L2' };
    const unknown = { lifter: null };
    expect(entriesOfLifter([own, other, unknown], 'L1', 'L1', lifterOf, true)).toEqual([own]);
    expect(entriesOfLifter([other, unknown], 'L1', 'L1', lifterOf, true)).toEqual([unknown]);
    expect(entriesOfLifter([other], 'L1', 'L1', lifterOf, true)).toEqual([]);
  });

  it('joins an unlinked result by name, preferring entries with no known lifter', () => {
    const own = { lifter: 'L1' };
    const unknown = { lifter: null };
    expect(entriesOfLifter([own, unknown], null, null, lifterOf, true)).toEqual([unknown]);
    expect(entriesOfLifter([own], null, null, lifterOf, true)).toEqual([own]);
    expect(entriesOfLifter([own], null, null, lifterOf, false)).toEqual([]);
  });

  it('joins a linked result to an entry with no known lifter only when it is the name’s one lifter there', () => {
    const unknown = { lifter: null };
    expect(entriesOfLifter([unknown, { lifter: null }], 'L1', null, lifterOf, true)).toEqual([]);
    expect(entriesOfLifter([unknown], 'L1', 'L1', lifterOf, true)).toEqual([unknown]);
  });

  it('reads previous results of the whole name only while one lifter holds them', () => {
    const [linked, marked, unlinked, other] = [{ name: 'A', lifterId: 'L1' }, { name: 'A', soleLifterId: 'L1' }, { name: 'A' }, { name: 'A', lifterId: 'L2' }];
    expect(sameLifterRows([linked, unlinked], 'L1')).toEqual([linked, unlinked]);
    expect(sameLifterRows([linked, marked, unlinked, other], 'L1')).toEqual([linked, marked]);
    expect(sameLifterRows([linked, marked, unlinked, other], null)).toEqual([unlinked]);
  });

  it('counts a club’s athletes by membership, so two lifters of one name are two and one lifter in two divisions is one', () => {
    const roster = [
      { name: 'John Smith', club: 'Club X', memberId: 'M1' },
      { name: 'John Smith', club: 'Club X', memberId: 'M2' },
      { name: 'Ada Lee', club: 'Club X', memberId: 'M3' },
      { name: 'Ada Lee', club: 'Club X', memberId: 'M3' },
      { name: 'Bo Day', club: 'Club X' },
      { name: 'BO DAY', club: 'Club X' },
    ];
    expect(clubAthleteCount(roster, 'Club X')).toBe(4);
    expect(clubAthleteCounts(roster)).toEqual([[clubKey('Club X'), 4]]);
  });
});
