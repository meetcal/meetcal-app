import { recordRow, syncSummary, tally } from '../../convex/scrapers/lib/recordRows';
import { recordClass } from '../../convex/scrapers/parse/recordClass';

const senior = { ageCategory: 'Senior', gender: 'Women', weightClass: '63kg' };

describe('record rows as the record syncs send them (#573)', () => {
  const holder = { name: 'Ann Lee', date: '2026-06-20' };

  it('sends a lift the source left out as missing and a lift of 0 as 0, under the scope it is given', () => {
    const record = recordClass(senior, { snatch: { value: 100, by: holder }, cj: { value: null }, total: { value: 0 } });
    expect(recordRow({ recordType: 'USAW' }, record)).toEqual({ recordType: 'USAW', ...senior, snatchRecord: 100, cjRecord: undefined, totalRecord: 0, snatchBy: holder, cjBy: undefined, totalBy: undefined });
    expect(recordRow({ wso: 'Ohio' }, record)).toMatchObject({ wso: 'Ohio', snatchRecord: 100 });
  });

  it('sends only the fields the mutation takes', () => {
    expect(recordRow({ recordType: 'USAW' }, recordClass({ ...senior, wso: 'Ohio' }))).not.toHaveProperty('wso');
  });

  it('counts what an upsert inserted, changed and left alone', () => {
    expect(tally([{ wasInsert: true, wasChanged: true }, { wasInsert: false, wasChanged: true }, { wasInsert: false, wasChanged: false }, { wasInsert: false, wasChanged: false }])).toEqual({ inserted: 1, updated: 1, unchanged: 2 });
    expect(tally([])).toEqual({ inserted: 0, updated: 0, unchanged: 0 });
  });

  it('says what a run stored, naming the classes it deleted', () => {
    const counts = { inserted: 1, updated: 2, unchanged: 3 };
    expect(syncSummary('records', '6 parsed', { ...counts, deleted: [] })).toBe('records: 6 parsed, 1 inserted, 2 updated, 0 deleted');
    expect(syncSummary('records', '6 parsed', { ...counts, deleted: ['U17 Men 56kg', 'U17 Men 60kg'] })).toBe('records: 6 parsed, 1 inserted, 2 updated, 2 deleted (U17 Men 56kg, U17 Men 60kg)');
  });
});
