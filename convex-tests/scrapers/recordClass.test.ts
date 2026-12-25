import { LIFT_NAMES, liftNamed, liftOf, recordClass, setLift, SPELLINGS_OF_LIFTS } from '../../convex/scrapers/parse/recordClass';

const ohioGirls = { wso: 'Ohio', ageCategory: 'U15', gender: 'Women', weightClass: '48' };
const ann = { name: 'Ann Lee', date: '2026-03-01' };

describe('the record class every records parser builds (#756)', () => {
  it.each([
    ['snatch', ['Snatch', 'SNATCH', ' snatch: ', 'Arraché']],
    ['cj', ['Clean & Jerk', 'Clean and Jerk', 'CLEANJERK', 'C&J', 'CJ', 'Épaulé-Jeté']],
    ['total', ['Total', 'TOTAL:']],
  ])('names %s however the source spells it', (lift, labels) => {
    expect(labels.map(liftNamed)).toEqual(labels.map(() => lift));
  });

  it('gives every spelling to one lift, and names no lift for a label that is not one', () => {
    const spellings = LIFT_NAMES.flatMap((lift) => SPELLINGS_OF_LIFTS[lift]);
    expect(new Set(spellings).size).toBe(spellings.length);
    expect(['', 'Bench', 'Total Sinclair', 'Snatch Balance'].map(liftNamed)).toEqual([null, null, null, null]);
  });

  it('starts every lift unset, keeps the fields the name carries, and keeps a stored 0', () => {
    expect(recordClass(ohioGirls)).toEqual({ ...ohioGirls, snatchRecord: null, cjRecord: null, totalRecord: null });
    expect(recordClass(ohioGirls, { snatch: { value: 61, by: ann }, cj: { value: null }, total: { value: 0 } })).toEqual({ ...ohioGirls, snatchRecord: 61, cjRecord: null, totalRecord: 0, snatchBy: ann });
  });

  it('replaces a lift together with its holder', () => {
    const record = recordClass(ohioGirls);
    setLift(record, 'cj', 80, ann);
    expect(liftOf(record, 'cj')).toEqual({ value: 80, by: ann });
    setLift(record, 'cj', 82, undefined);
    expect(liftOf(record, 'cj')).toEqual({ value: 82, by: undefined });
    expect(record).not.toHaveProperty('cjBy');
  });
});
