import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BWL_RECORD_AGES, bwlWeightClass, parseBwlRecords, readLift, recordsPageHtml, sectionGroup, type BwlRecord } from '../../convex/scrapers/parse/bwlRecords';
import { parseHtml } from '../../convex/scrapers/lib/html';
import { JOBS } from '../../convex/cronJobs';

const payload: unknown = JSON.parse(readFileSync(join(__dirname, 'fixtures/bwl-records-20261219.json'), 'utf8'));
const html = recordsPageHtml(payload);

const find = (records: readonly BwlRecord[], ageCategory: string, gender: string, weightClass: string) =>
  records.find((r) => r.ageCategory === ageCategory && r.gender === gender && r.weightClass === weightClass);

const medal = (inner: string) => parseHtml(`<p class="bwl-results__medal-text">${inner}</p>`).querySelector('p')!;

const page = (items: string) =>
  `<div class="bwl-results__main"><h3 class="bwl-results__rowtitle">Weightlifting</h3><div class="bwl-results__items">${items}</div></div>`;

const item = (title: string, classes: string) =>
  `<div class="bwl-results__item"><span class="bwl-results__item-title">${title}</span><div class="bwl-results__cats">${classes}</div></div>`;

const category = (title: string, lifts: string[]) =>
  `<div class="bwl-results__cat"><h4 class="bwl-results__cat-title">${title}</h4><ol>${lifts.map((lift) => `<li><p class="bwl-results__medal-text">${lift}</p></li>`).join('')}</ol></div>`;

const standardClass = (title: string) =>
  category(title, ['<strong>Snatch:</strong><br />100kg &#8211; British Standard', '<strong>Clean &amp; Jerk:</strong><br />120kg &#8211; British Standard', '<strong>Total:</strong><br />220kg &#8211; British Standard']);

const everySection = (except: string[] = []) =>
  BWL_RECORD_AGES.flatMap((age) => ['Men', 'Women'].map((gender) => `${age === 'Senior' ? 'Senior' : `Under ${age.slice(1)}`} ${gender}`))
    .filter((title) => !except.includes(title))
    .map((title) => item(title, standardClass('60kg Category')))
    .join('');

describe('British records page', () => {
  const { records, failures } = parseBwlRecords(html);

  it('reads all eighty classes of the ten weightlifting sections, and not the para powerlifting ones', () => {
    expect(failures).toEqual([]);
    expect(records).toHaveLength(80);
    const sections = new Map<string, number>();
    for (const r of records) sections.set(`${r.ageCategory} ${r.gender}`, (sections.get(`${r.ageCategory} ${r.gender}`) ?? 0) + 1);
    expect([...sections]).toEqual(
      ['Senior Men', 'Senior Women', 'U23 Men', 'U23 Women', 'U20 Men', 'U20 Women', 'U17 Men', 'U17 Women', 'U15 Men', 'U15 Women'].map((section) => [section, 8]),
    );
    expect(records.every((r) => r.recordType === 'BWL')).toBe(true);
    expect(find(records, 'Senior', 'Men', '107+kg')).toBeUndefined();
  });

  it('names the classes as the USAW records do, the heaviest with a trailing plus', () => {
    expect(records.filter((r) => r.ageCategory === 'Senior' && r.gender === 'Men').map((r) => r.weightClass)).toEqual([
      '60kg', '65kg', '70kg', '75kg', '85kg', '95kg', '110kg', '110+kg',
    ]);
    expect(records.filter((r) => r.ageCategory === 'U15' && r.gender === 'Women').map((r) => r.weightClass)).toEqual([
      '41kg', '45kg', '49kg', '53kg', '57kg', '61kg', '69kg', '69+kg',
    ]);
  });

  it('stores an unclaimed British Standard as the record, held by "Standard" with no meet or date', () => {
    expect(find(records, 'Senior', 'Men', '60kg')).toEqual({
      recordType: 'BWL',
      ageCategory: 'Senior',
      gender: 'Men',
      weightClass: '60kg',
      snatchRecord: 113,
      snatchBy: { name: 'Standard' },
      cjRecord: 139,
      cjBy: { name: 'Standard' },
      totalRecord: 252,
      totalBy: { name: 'Standard' },
    });
  });

  it('reads a holder and the meet the record was set at', () => {
    expect(find(records, 'Senior', 'Men', '110kg')).toMatchObject({
      snatchRecord: 170,
      snatchBy: { name: 'Cyrille Tchatchet II', location: 'IWF World Championships 2026' },
      cjRecord: 208,
      cjBy: { name: 'Cyrille Tchatchet', location: 'Commonwealth Games 2026' },
      totalRecord: 374,
    });
    expect(find(records, 'U20', 'Men', '65kg')?.snatchBy).toEqual({ name: 'Harrison McGrogan', location: 'European Youth & U15 Championships' });
    expect(find(records, 'U15', 'Women', '53kg')?.snatchBy).toEqual({ name: 'Daisey Walker-Jones', location: 'England Age Group Championships 2026' });
  });

  it('reads a total written into its label ("Total – 295kg:" then "British Standard")', () => {
    expect(find(records, 'Senior', 'Men', '70kg')).toMatchObject({ totalRecord: 295, totalBy: { name: 'Standard' } });
    expect(find(records, 'Senior', 'Women', '49kg')).toMatchObject({ totalRecord: 174, totalBy: { name: 'Standard' } });
    expect(readLift(medal('<strong>Total - 312kg:</strong><br>British Standard'))).toEqual({
      field: 'totalRecord',
      value: 312,
      holder: { name: 'Standard' },
    });
    expect(readLift(medal('<strong>Total:</strong><br>312kg &#8211; Jane Doe &#8211; Meet 2026')).holder).toEqual({ name: 'Jane Doe', location: 'Meet 2026' });
  });

  it('refuses a lift it cannot read', () => {
    expect(() => readLift(medal('<strong>Bench:</strong><br>100kg &#8211; British Standard'))).toThrow('unreadable lift label');
    expect(() => readLift(medal('<strong>Snatch:</strong><br>British Standard'))).toThrow('no weight');
    expect(() => readLift(medal('<strong>Snatch:</strong><br>100kg'))).toThrow('no holder');
  });

  it('knows the sections and classes by the names BWL gives them', () => {
    expect(sectionGroup('Under 23 Women')).toEqual({ ageCategory: 'U23', gender: 'Women' });
    expect(sectionGroup('Senior Men')).toEqual({ ageCategory: 'Senior', gender: 'Men' });
    expect(sectionGroup('Under 13 Men')).toBeNull();
    expect(sectionGroup("Men's Para Powerlifting")).toBeNull();
    expect(bwlWeightClass('86+kg Category')).toBe('86+kg');
    expect(() => bwlWeightClass('Heavyweight')).toThrow('unreadable class heading');
  });

  it('fails loudly on a page with no weightlifting records', () => {
    expect(() => parseBwlRecords('<div class="bwl-results__main"><h3 class="bwl-results__rowtitle">Para Powerlifting</h3></div>')).toThrow('expected one Weightlifting records section');
    expect(() => parseBwlRecords('<p>Nothing here</p>')).toThrow('found 0');
    expect(() => recordsPageHtml([])).toThrow('without the page');
    expect(() => recordsPageHtml({ code: 'rest_no_route' })).toThrow('without the page');
  });

  it('names a section it could not read, a section it does not know, and a section the page left out', () => {
    const broken = item('Senior Women', category('49kg Category', ['<strong>Snatch:</strong><br />78kg &#8211; British Standard']));
    const parsed = parseBwlRecords(page(everySection(['Senior Women', 'Under 15 Men']) + broken + item('Under 13 Men', standardClass('40kg Category'))));
    expect(parsed.records).toHaveLength(8);
    expect(parsed.failures.map((f) => f.source)).toEqual(['Senior Women', 'section Under 13 Men', 'U15 Men']);
    expect(parsed.failures[0]?.error).toBe('49kg has no cjRecord, totalRecord');
    expect(parsed.failures[2]?.error).toBe('not on the page');
  });

  it('refuses a section listing a class twice, or listed twice itself', () => {
    const twice = parseBwlRecords(page(everySection(['Under 20 Men']) + item('Under 20 Men', standardClass('60kg Category') + standardClass('60kg Category'))));
    expect(twice.failures).toEqual([{ source: 'U20 Men', error: 'lists 60kg twice' }]);
    const repeated = parseBwlRecords(page(everySection() + item('Senior Men', standardClass('65kg Category'))));
    expect(repeated.failures).toEqual([{ source: 'Senior Men', error: 'the page lists this section twice' }]);
  });

  it('runs nightly after the IWF world records', () => {
    expect(JOBS['bwl-records']?.schedule).toBe('25 4 * * *');
  });
});
