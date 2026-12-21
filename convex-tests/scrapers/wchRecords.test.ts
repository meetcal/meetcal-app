import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  NATIONAL_AGES,
  nationalGroup,
  newestRecordsWorkbook,
  parseWchNationalRecords,
  recordsWorkbookLink,
  wchRecordDate,
  wchWeightClass,
  type WchRecord,
} from '../../convex/scrapers/parse/wchRecords';
import { mastersGroup, parseWchMastersRecords } from '../../convex/scrapers/parse/wchMastersRecords';
import { readWorkbook } from '../../convex/scrapers/lib/xlsxRead';
import type { Cell, Sheet } from '../../convex/lib/xlsx';
import { JOBS } from '../../convex/cronJobs';

const workbook = readWorkbook(new Uint8Array(readFileSync(join(__dirname, 'fixtures/wch-records-20261219.xlsx'))));
const mastersPage = readFileSync(join(__dirname, 'fixtures/wchm-records-20261219.html'), 'utf8');

const find = (records: readonly WchRecord[], ageCategory: string, gender: string, weightClass: string) =>
  records.find((r) => r.ageCategory === ageCategory && r.gender === gender && r.weightClass === weightClass);

const HEADER: Cell[] = ['Category', 'Lift', 'Record', 'Athlete', 'Province', 'Date', 'Session'];

const classRows = (weightClass: string, value = 100): Cell[][] => [
  [weightClass, 'Snatch', value, 'Jane Doe', 'QC', '2025-05-18'],
  [weightClass, 'Clean & Jerk', value + 20, 'Jane Doe', 'QC', 45997],
  [weightClass, 'Total', value * 2 + 20, 'Jane Doe', 'QC', '2018-20-01'],
];

const block = (title: string, rows: Cell[][] = classRows('48')): Cell[][] => [[title], HEADER, ...rows, []];

const everyBlock = (except: string[] = []) =>
  NATIONAL_AGES.flatMap((age) => ['Women', 'Men'].map((gender) => `${age} ${gender}`))
    .filter((title) => !except.includes(title))
    .flatMap((title) => block(title));

const sheet = (rows: Cell[][], name = 'Records'): Sheet[] => [{ name, rows }];

const mastersRow = (ageGroup: string, gender: string, lift: string, record: string, weightClass: string, holder: string[] = ['', '', '', '']) =>
  `<tr><td>WCHM</td><td>${ageGroup}</td><td>${gender}</td><td>34</td><td>${lift}</td><td>${record}</td>${holder.map((cell) => `<td>${cell}</td>`).join('')}<td>${weightClass}</td></tr>`;

const mastersTable = (rows: string) =>
  `<table><thead><tr><th>Prov.</th><th>AgeGroup</th><th>Gender</th><th>ageCat</th><th>Lift</th><th>Record</th><th>Name</th><th>Date</th><th>Place</th><th>Event</th><th>WeightClass</th></tr></thead><tbody>${rows}</tbody></table>`;

const mastersPageWith = (rows: string) => mastersPage.replace('</tbody>', `${rows}</tbody>`);

describe('Weightlifting Canada national records workbook', () => {
  const { records, failures } = parseWchNationalRecords(workbook);

  it('reads the eight classes of each of the four blocks', () => {
    expect(failures).toEqual([]);
    expect(records).toHaveLength(32);
    expect(records.every((r) => r.recordType === 'WCH')).toBe(true);
    expect(records.filter((r) => r.ageCategory === 'Junior' && r.gender === 'Women').map((r) => r.weightClass)).toEqual([
      '48kg', '53kg', '58kg', '63kg', '69kg', '77kg', '86kg', '86+kg',
    ]);
    expect(records.filter((r) => r.ageCategory === 'Senior' && r.gender === 'Men').map((r) => r.weightClass)).toEqual([
      '60kg', '65kg', '71kg', '79kg', '88kg', '94kg', '110kg', '110+kg',
    ]);
  });

  it('stores each lift with its holder and the day it was set', () => {
    expect(find(records, 'Junior', 'Women', '48kg')).toEqual({
      recordType: 'WCH',
      ageCategory: 'Junior',
      gender: 'Women',
      weightClass: '48kg',
      snatchRecord: 77,
      cjRecord: 98,
      totalRecord: 175,
      snatchBy: { name: 'Rébéka Groulx', date: '2025-10-03' },
      cjBy: { name: 'Rébéka Groulx', date: '2025-10-03' },
      totalBy: { name: 'Rébéka Groulx', date: '2025-10-03' },
    });
  });

  it('keeps half-kilo records', () => {
    expect(find(records, 'Senior', 'Women', '53kg')?.totalRecord).toBe(197.5);
    expect(find(records, 'Senior', 'Men', '110kg')?.totalRecord).toBe(377.5);
  });

  it('reads Excel serial dates, and stores a date that is not a calendar day as unknown', () => {
    expect(find(records, 'Junior', 'Women', '53kg')?.snatchBy).toEqual({ name: 'Ann-Maxime Bouffard', date: '2018-05-20' });
    expect(find(records, 'Senior', 'Women', '58kg')?.snatchBy).toEqual({ name: 'Ann-Sophie Taschereau', date: '2025-12-06' });
    expect(find(records, 'Junior', 'Men', '71kg')?.snatchBy).toEqual({ name: 'Nicolay Varbanov' });
    expect(wchRecordDate(43240)).toBe('2018-05-20');
    expect(wchRecordDate(46000.875)).toBe('2025-12-09');
    for (const invalid of [2025, 99999, 20250420, Infinity, NaN]) expect(wchRecordDate(invalid)).toBeUndefined();
    expect(wchRecordDate(' 2012-03-31 ')).toBe('2012-03-31');
    expect(wchRecordDate('2018-20-01')).toBeUndefined();
    expect(wchRecordDate('2023-02-29')).toBeUndefined();
    expect(wchRecordDate('03/31/2012')).toBeUndefined();
    expect(wchRecordDate(0)).toBeUndefined();
    expect(wchRecordDate(undefined)).toBeUndefined();
  });

  it('names the classes as the other records do, the heaviest with a trailing plus', () => {
    expect(wchWeightClass('48')).toBe('48kg');
    expect(wchWeightClass('>86')).toBe('86+kg');
    expect(wchWeightClass('110+')).toBe('110+kg');
    expect(() => wchWeightClass('Heavy')).toThrow('unreadable weight class');
  });

  it('knows the blocks by the titles the workbook gives them', () => {
    expect(nationalGroup('Junior Women')).toEqual({ ageCategory: 'Junior', gender: 'Women' });
    expect(nationalGroup(' senior  men ')).toEqual({ ageCategory: 'Senior', gender: 'Men' });
    expect(nationalGroup('Youth Men')).toBeNull();
  });

  it('stores the session a record was set at as its location', () => {
    const parsed = parseWchNationalRecords(sheet([...everyBlock(['Senior Men']), ...block('Senior Men', [
      ['60', 'Snatch', 105, 'Antonin Lanoue', 'QC', '2025-06-06', 'Canadian Championships'],
      ['60', 'Clean & Jerk', 140, 'Antonin Lanoue', 'QC', '2025-11-01'],
      ['60', 'Total', 244, 'Antonin Lanoue', 'QC', '2025-11-01'],
    ])]));
    expect(find(parsed.records, 'Senior', 'Men', '60kg')?.snatchBy).toEqual({ name: 'Antonin Lanoue', date: '2025-06-06', location: 'Canadian Championships' });
  });

  it('names a block it could not read, a block it does not know, a block listed twice and a block left out', () => {
    const broken = block('Junior Men', classRows('60').slice(0, 2));
    const parsed = parseWchNationalRecords(sheet([...everyBlock(['Junior Men', 'Senior Women']), ...broken, ...block('Youth Men'), ...block('Senior Men')]));
    expect(parsed.records).toHaveLength(2);
    expect(parsed.failures).toEqual([
      { source: 'Junior Men', error: '60kg has no totalRecord' },
      { source: 'block Youth Men', error: expect.stringContaining('is not a block the parser knows') },
      { source: 'Senior Men', error: 'the workbook lists this block twice' },
      { source: 'Senior Women', error: 'not in the workbook' },
    ]);
  });

  it('refuses a block with a row it cannot read', () => {
    const failuresOf = (rows: Cell[][]) => parseWchNationalRecords(sheet([...everyBlock(['Junior Women']), ...block('Junior Women', rows)])).failures;
    expect(failuresOf([...classRows('48'), ...classRows('48')])).toEqual([{ source: 'Junior Women', error: '48kg lists its snatchRecord twice' }]);
    expect(failuresOf([['48', 'Bench', 100, 'Jane Doe', 'QC', '2025-05-18']])).toEqual([{ source: 'Junior Women', error: '48kg has an unreadable lift "Bench"' }]);
    expect(failuresOf([['48', 'Snatch', '', 'Jane Doe', 'QC', '2025-05-18']])).toEqual([{ source: 'Junior Women', error: 'unreadable record ""' }]);
    expect(failuresOf([])).toEqual([{ source: 'Junior Women', error: 'lists no weight classes' }]);
    const headerless = parseWchNationalRecords(sheet([...everyBlock(['Junior Women']), ['Junior Women'], ['Category', 'Lift', 'Record'], ...classRows('48')])).failures;
    expect(headerless[0]?.error).toContain('has no athlete, date column');
  });

  it('fails loudly on a workbook it cannot read at all', () => {
    expect(() => parseWchNationalRecords(sheet(everyBlock(), 'Sheet1'))).toThrow('has no Records sheet (it has "Sheet1")');
    expect(() => parseWchNationalRecords(sheet([[...HEADER], ...everyBlock()]))).toThrow('a row before any block title');
  });
});

describe('finding the current national records workbook', () => {
  const button = (text: string, href: string) => `<a class="button" href="${href}"><span>${text}</span><span></span></a>`;
  const workbookUrl = 'https://weightliftingcanada.ca/wp-content/uploads/2026/01/WCH-Records.xlsx';

  it('follows the RECORDS link on the events and results page', () => {
    const page = button('**NEW WEIGHT CATEGORY RECORDS (Effective May 2025)', workbookUrl) + button('RANKINGS', 'https://docs.google.com/x') + button('RECORDS', workbookUrl);
    expect(recordsWorkbookLink(page)).toBe(workbookUrl);
    expect(recordsWorkbookLink(button('RECORDS', 'https://weightliftingcanada.ca/records.pdf'))).toBeNull();
    expect(() => recordsWorkbookLink(button('RECORDS', workbookUrl) + button('Records', 'https://weightliftingcanada.ca/old-Records.xlsx'))).toThrow('2 different RECORDS workbooks');
  });

  it('falls back to the newest records workbook the media API lists', () => {
    const media = [
      { date: '2025-05-06T10:00:00', source_url: 'https://weightliftingcanada.ca/wp-content/uploads/2025/05/WCH-Records-May-2025.xlsx' },
      { date: '2026-01-24T15:55:38', source_url: workbookUrl },
      { date: '2026-02-01T09:00:00', source_url: 'https://weightliftingcanada.ca/wp-content/uploads/2026/02/Results.xlsx' },
      { date: '2026-03-01T09:00:00', source_url: 'https://weightliftingcanada.ca/wp-content/uploads/2026/03/WCH-Records.pdf' },
    ];
    expect(newestRecordsWorkbook(media)).toBe(workbookUrl);
    expect(() => newestRecordsWorkbook([])).toThrow('names a records workbook');
    expect(() => newestRecordsWorkbook({ code: 'rest_no_route' })).toThrow('answered an object, not a list');
  });
});

describe('Weightlifting Canada masters records page', () => {
  const { records, failures } = parseWchMastersRecords(mastersPage);

  it('reads every class with a record in the twenty-eight age groups', () => {
    expect(failures).toEqual([]);
    expect(records).toHaveLength(200);
    expect(records.every((r) => r.recordType === 'WCH')).toBe(true);
    expect([...new Set(records.map((r) => `${r.ageCategory} ${r.gender}`))]).toHaveLength(25);
    expect(records.filter((r) => r.ageCategory === 'Masters 30' && r.gender === 'Women').map((r) => r.weightClass)).toEqual([
      '49kg', '53kg', '57kg', '61kg', '69kg', '77kg', '86kg', '86+kg',
    ]);
  });

  it('stores a record and its holder, meet, place and day', () => {
    expect(find(records, 'Masters 30', 'Men', '60kg')).toEqual({
      recordType: 'WCH',
      ageCategory: 'Masters 30',
      gender: 'Men',
      weightClass: '60kg',
      snatchRecord: 88,
      cjRecord: 105,
      totalRecord: 193,
      snatchBy: { name: 'Darryn Lacomel', date: '2025-06-29', location: 'Canadian Masters Weightlifting, Calgary, AB' },
      cjBy: { name: 'Darryn Lacomel', date: '2025-06-29', location: 'Canadian Masters Weightlifting, Calgary, AB' },
      totalBy: { name: 'Darryn Lacomel', date: '2025-06-29', location: 'Canadian Masters Weightlifting, Calgary, AB' },
    });
  });

  it('stores an unclaimed standard as the record, held by "Standard" with no meet or date', () => {
    expect(find(records, 'Masters 30', 'Men', '65kg')).toMatchObject({
      snatchRecord: 80,
      snatchBy: { name: 'Standard' },
      cjRecord: 100,
      cjBy: { name: 'Standard' },
      totalRecord: 180,
      totalBy: { name: 'Standard' },
    });
    const holders = records.flatMap((r) => [r.snatchBy, r.cjBy, r.totalBy]);
    expect(holders.filter((holder) => holder?.name === 'Standard')).toHaveLength(191);
    expect(holders.filter((holder) => holder !== undefined && holder.name !== 'Standard')).toHaveLength(409);
  });

  it('leaves out a class the page lists with no record at all, and keeps a lift left blank in a class with others', () => {
    expect(find(records, 'Masters 95', 'Men', '60kg')).toBeUndefined();
    expect(find(records, 'Masters 90', 'Women', '49kg')).toBeUndefined();
    const partial = parseWchMastersRecords(
      mastersTable(
        ['SNATCH', 'CLEANJERK', 'TOTAL'].map((lift) => mastersRow('W35', 'F', lift, lift === 'SNATCH' ? '' : '50', '53kg')).join(''),
      ),
    );
    expect(find(partial.records, 'Masters 35', 'Women', '53kg')).toMatchObject({ snatchRecord: null, cjRecord: 50, totalRecord: 50 });
    expect(find(partial.records, 'Masters 35', 'Women', '53kg')?.snatchBy).toBeUndefined();
  });

  it('labels the age groups as the USAW masters records do', () => {
    expect(mastersGroup('M30')).toEqual({ ageCategory: 'Masters 30', gender: 'Men' });
    expect(mastersGroup('W95')).toEqual({ ageCategory: 'Masters 95', gender: 'Women' });
    expect(mastersGroup('M100')).toBeNull();
    expect(mastersGroup('Open')).toBeNull();
  });

  it('names an age group it does not know, an age group with a row it cannot read, and an age group left out', () => {
    const parsed = parseWchMastersRecords(
      mastersPageWith(mastersRow('M100', 'M', 'SNATCH', '40', '60kg') + mastersRow('W35', 'M', 'SNATCH', '40', '49kg')).replace(/<tr><td>WCHM<\/td><td>M95<\/td>.*?<\/tr>\n/g, ''),
    );
    expect(parsed.records).toHaveLength(192);
    expect(parsed.failures).toEqual([
      { source: 'age group M100', error: expect.stringContaining('is not an age group the parser knows') },
      { source: 'Masters 35 Women', error: 'a W35 row has gender "M"' },
      { source: 'Masters 95 Men', error: 'not on the page' },
    ]);
  });

  it('refuses a class with a lift twice or a lift missing', () => {
    const lifts = (rows: string) => parseWchMastersRecords(mastersPageWith(rows)).failures;
    expect(lifts(mastersRow('M40', 'M', 'SNATCH', '120', '60kg'))).toEqual([{ source: 'Masters 40 Men', error: '60kg lists its snatchRecord twice' }]);
    expect(lifts(mastersRow('M40', 'M', 'SNATCH', '120', '140kg'))).toEqual([{ source: 'Masters 40 Men', error: '140kg has no cjRecord, totalRecord' }]);
    expect(lifts(mastersRow('M40', 'M', 'PRESS', '120', '60kg'))).toEqual([{ source: 'Masters 40 Men', error: '60kg has an unreadable lift "PRESS"' }]);
    expect(lifts(mastersRow('M40', 'M', 'SNATCH', 'n/a', '60kg'))).toEqual([{ source: 'Masters 40 Men', error: '60kg has an unreadable record "n/a"' }]);
  });

  it('fails loudly on a page without the records table', () => {
    expect(() => parseWchMastersRecords('<p>Moved</p>')).toThrow('expected one masters records table on the page, found 0');
    expect(() => parseWchMastersRecords(mastersTable('') + mastersTable(''))).toThrow('found 2');
  });

  it('runs nightly after the British records', () => {
    expect(JOBS['wch-records']?.schedule).toBe('30 4 * * *');
  });
});
