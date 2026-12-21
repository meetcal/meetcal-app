import { JOBS } from '../../convex/cronJobs';
import { pruneRecords, upsertRecords } from '../../convex/ingest';
import { IWF_SENIOR_CLASSES_2026 } from '../../convex/lib/weightClass';
import { HOME_NATIONS, isMaintainedWso } from '../../convex/lib/wsoSources';
import { BRITISH_SOURCES, run } from '../../convex/scrapers/bwlHomeNationRecords';
import { parseBritishMasters, MASTERS_GROUPS } from '../../convex/scrapers/parse/bwlMasters';
import { parseNorthernIrelandRecords, parseScottishRecords, parseWelshRecords } from '../../convex/scrapers/parse/homeNationRecords';
import { northernIrelandRecordLink, scottishRecordLinks, welshRecordLinks } from '../../convex/scrapers/parse/homeNationSources';
import { fakeDb, handlerOf } from '../fakeDb';

const lifts = ['Snatch', 'Clean & Jerk', 'Total'];
const marks = [74, 89, 160];

describe('British record books', () => {
  it('runs independent source jobs and refuses mixed national selections', async () => {
    expect(JOBS['bwl-home-nation-records']?.run.kind).toBe('sources');
    expect(JOBS['bwl-masters-records']?.run.kind).toBe('action');
    expect(BRITISH_SOURCES.map((s) => s.wso)).toEqual(HOME_NATIONS);
    expect(HOME_NATIONS.every(isMaintainedWso)).toBe(true);
    await expect(handlerOf(run)({}, { only: ['Wales', 'Ontario'] })).rejects.toThrow('British home nation');
  });

  it('keeps independent British Masters marks and omits unclaimed zero, adaptive and placeholder dates', () => {
    function book() {
      const items = ['Male', 'Female'].flatMap((sex) =>
        lifts.map((record_type, i) => ({
          sex,
          expand: { age_group: { age_group: sex === 'Male' ? 'M45' : 'W45' } },
          adaptive: 'No',
          record_type,
          record_weight: marks[i],
          record_holder_name: 'A. Lifter',
          weight_group: sex === 'Male' ? '110+' : '86+',
          Venue: 'Telford',
          date: '01/01/2000',
        })),
      );
      return {
        page: 1,
        totalPages: 1,
        totalItems: items.length + 2,
        items: [...items, { adaptive: 'Yes' }, { adaptive: 'No', record_weight: 0, record_holder_name: 'Female Qualification Standards' }],
      };
    }
    const rows = parseBritishMasters(book());
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual(
      expect.objectContaining({
        recordType: 'BWL',
        weightClass: '110+kg',
        ageCategory: 'Masters 45',
        totalRecord: 160,
        totalBy: { name: 'A. Lifter', location: 'Telford' },
      }),
    );
    expect(() => parseBritishMasters({ ...book(), totalPages: 2 })).toThrow('incomplete');
    expect(() => parseBritishMasters({ ...book(), items: [] })).toThrow('incomplete');
    const bad = book();
    const items = bad.items.map((row, i) => (i ? row : { ...row, sex: 'Female' }));
    expect(() => parseBritishMasters({ ...bad, items })).toThrow('unrecognized');
  });

  it('neither prunes across the national and Masters books nor discards a verified class or holder', async () => {
    const base = { gender: 'Men', recordType: 'BWL', snatchRecord: 91, snatchBy: { name: 'A. Lifter' }, ageCategory: 'Masters 40' };
    const rows = IWF_SENIOR_CLASSES_2026.Men.map((weight) => ({ ...base, weightClass: weight + 'kg' }));
    const { db } = fakeDb({ records: [...rows, { ...base, ageCategory: 'Senior', weightClass: '60kg' }] });
    const args = { recordType: 'BWL', dryRun: true, groups: MASTERS_GROUPS };
    const prune = handlerOf(pruneRecords);
    await expect(prune({ db }, { ...args, keep: rows })).resolves.toEqual({ deleted: [] });
    await expect(prune({ db }, { ...args, keep: rows.slice(1) })).rejects.toThrow('British record classes');
    await expect(handlerOf(upsertRecords)({ db }, { rows: [{ ...base, weightClass: '60kg', snatchBy: { name: 'Standard' } }] })).rejects.toThrow('holder');
  });

  it('identifies current Welsh documents, rejects archived and cross-origin links, and keeps day-first dates', () => {
    const docs = ['SENIOR', 'UNDER 23', 'UNDER 20', 'UNDER 17', 'UNDER 15'].flatMap((age, i) =>
      (i > 2 ? ['GIRLS', 'BOYS'] : ['FEMALE', 'MALE']).map(
        (sex) =>
          '<div class="document"><div class="title">' +
          sex +
          ' ' +
          age +
          ' Weightlifting Records</div><a href="https://d2n00kviw8ahc6.cloudfront.net/docs/uploads/' +
          sex +
          i +
          '.pdf"></a></div>',
      ),
    );
    expect(welshRecordLinks(docs.join(''))).toHaveLength(10);
    const html = docs.join('').replace('FEMALE SENIOR Weightlifting Records', 'FEMALE SENIOR Weightlifting Records (up to 2026)');
    expect(() => welshRecordLinks(html)).toThrow('one current');
    expect(() => welshRecordLinks(docs.join('').replace('d2n00kviw8ahc6.cloudfront.net', 'unrelated.example'))).toThrow('one current');
    const group = { gender: 'Women', ageCategory: 'Senior' };
    const lines = [
      'SENIOR - FEMALE',
      ...IWF_SENIOR_CLASSES_2026.Women.flatMap((weight) => [
        weight + ' kg Category',
        'Welsh Standard Snatch 74',
        'Welsh Standard Clean and Jerk 89',
        'A. Lifter Total 160 Cardiff 2nd August 2026',
      ]),
    ];
    expect(parseWelshRecords(lines, group)[7]).toMatchObject({
      weightClass: '86+',
      snatchBy: { name: 'Standard' },
      totalBy: { name: 'A. Lifter', date: '2026-08-02', location: 'Cardiff' },
    });
    expect(() => parseWelshRecords(lines.slice(0, -1), group)).toThrow('incomplete');
    expect(() => parseWelshRecords(lines, { ...group, ageCategory: 'U15' })).toThrow('wrong Welsh');
  });

  it('reads the Scottish sheet types independently, including a vacant women’s 85 group', () => {
    const names = [
      'Scottish Records- MALE - New Format.xls',
      'Scottish Records- FEMALE - New Format.xlsx',
      '2026 Female Masters Records.xlsx',
      'Scottish Master Records- MALE.xlsx',
      'Scottish University Records - FEMALE.xlsx',
    ];
    const links = names.map((name, i) => '<a href="/_files/ugd/' + i + '.xlsx?dn=' + encodeURIComponent(name) + '"></a>');
    expect(scottishRecordLinks(links.join(''))).toHaveLength(4);
    expect(() => scottishRecordLinks(links.slice(1).join(''))).toThrow('one current');
    const header = ['', 'Weight Class-', 'Snatch', 'Lift', 'Clean & Jerk', 'Lift', 'Total', 'Lift'];
    const blocks = Array.from({ length: 10 }, (_, i) => [
      ['', 'F-' + (35 + 5 * i) + ' Female'],
      ...IWF_SENIOR_CLASSES_2026.Women.map((c) => ['', c + ' kg', 'WLS Standard', 74, 'A. Lifter', 89, 'A. Lifter', 160]),
    ]);
    const female = [{ name: 'Sheet1', rows: [header, ...blocks.flat(), ['', 'F-85 Female'], ['', '48 kg']] }];
    const women = parseScottishRecords(female, 'Women', true);
    expect(women).toHaveLength(80);
    expect(women[0]).toMatchObject({ ageCategory: 'Masters 35', snatchBy: { name: 'Standard' }, totalRecord: 160 });
    const male = Array.from({ length: 11 }, (_, i) => ({
      name: 'M-' + (35 + 5 * i),
      rows: [
        ['', 'SCOTTISH MASTERS RECORDS - (MALE)'],
        ['', '', 'Lift', '', 'Holder', 'Date'],
        ...IWF_SENIOR_CLASSES_2026.Men.flatMap((c) => lifts.map((lift, j) => ['', j ? '' : c, lift, 90, 'A. Lifter', 45759, 'Meet', 'Glasgow'])),
      ],
    }));
    expect(parseScottishRecords(male, 'Men', true)[87]).toMatchObject({
      ageCategory: 'Masters 85',
      weightClass: '110+',
      cjBy: { name: 'A. Lifter', date: '2025-04-12', location: 'Glasgow' },
    });
    expect(() => parseScottishRecords(male.slice(1), 'Men', true)).toThrow('incomplete');
  });

  it('takes the latest NIWL current-class workbook and never invents a missing class', () => {
    const url = 'https://niweightlifting.com/wp-content/uploads/2026/11/NI-Records-New-Classes.xlsx';
    expect(
      northernIrelandRecordLink([
        { source_url: url.replace('.xlsx', '.pdf'), date: '2027' },
        { source_url: url, date: '2026' },
        { source_url: url.replace('11/', '09/'), date: '2025' },
      ]),
    ).toBe(url);
    expect(() => northernIrelandRecordLink([{ source_url: 'https://niweightlifting.com/old.zip', date: '2025' }])).toThrow('one current');
    const rows = [
      ['Federation', '', '', '', '', 'Lift', '', 'Athlete'],
      ...['Men', 'Women'].flatMap((gender) =>
        lifts.map((lift) => ['NIWL', 'NORTHERN IRELAND', 'SENIOR', gender, gender === 'Men' ? 60 : 49, lift, 60, 'NIWL Standard', '', 46235, 'N/A - standard']),
      ),
    ];
    const records = parseNorthernIrelandRecords([{ name: 'Records', rows }]);
    expect(records).toHaveLength(2);
    expect(records[1]?.totalBy).toEqual({ name: 'Standard' });
    expect(() => parseNorthernIrelandRecords([{ name: 'Records', rows: [...rows, ...rows.slice(1)] }])).toThrow('duplicate');
  });
});
