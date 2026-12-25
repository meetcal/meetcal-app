import { JOBS } from '../../convex/cronJobs';
import { replaceQualifyingTotalSet } from '../../convex/ingest';
import { IWF_SENIOR_CLASSES_2026 } from '../../convex/lib/weightClass';
import { BWL_CHAMPIONSHIP_PAGES, britishTotalsFiles, parseBritishTotals } from '../../convex/scrapers/parse/bwlQualifyingTotals';
import { fakeMutationCtx, handlerOf } from '../support/fakeDb';

const classes = IWF_SENIOR_CLASSES_2026;
const link = 'https://britishweightlifting.org/wp-content/uploads/2026/12/EAG-QS-2027.pdf';
const age = { year: 2027, title: 'English Age Group Championships', url: link };
const university = { ...age, title: 'BUCS Championships' };
const cover = ['2027 English Age Group Championships', 'Qualification System | 19–21 February 2027'];
const younger = ['U15 U15 U15 U17 U17 U17', 'category invitation minimum category invitation minimum'];
const older = 'Category U20 invitation U20 minimum U23 invitation U23 minimum';
const minimums = classes.Women.map((w, i) => w + 'kg 93 ' + classes.Men[i] + 'kg 144');
const makeYouth = (first: string, second: string) => first.split(' ').map((w, i) => w + 'kg 132 90 ' + second.split(' ')[i] + 'kg 166 102');
const women = makeYouth('41 45 49 53 57 61 69 +69', '45 49 53 57 61 69 77 +77');
const men = makeYouth('51 55 60 65 70 75 85 +85', '55 60 65 70 75 85 95 +95');
const ageBook = [
  cover,
  [
    'U20 & U23 invitation and qualification totals (kg)',
    'Men',
    older,
    ...classes.Men.map((c) => c + 'kg 214 145 219 160'),
    'Women',
    older,
    ...classes.Women.map((c) => c + 'kg 140 86 144 95'),
    'U15 & U17 invitation and qualification totals (kg)',
    'Men',
    ...younger,
    ...men,
    'Women',
    ...younger,
    ...women.slice(0, 6),
    'Final Version Page 2 of 3',
  ],
  [...younger, ...women.slice(6), 'U10 & U12 bodyweight categories', '41kg 49kg 36kg 41kg'],
];
const bucs = [
  ['2027 British University and Colleges Sports (BUCS)', 'Qualification System'],
  ['Women Men', 'Weight Class Minimum Weight Class Minimum', 'Qualification Qualification', ...minimums],
];

describe('British qualification documents', () => {
  it('reads the upcoming championship page, ignores results, old books and other hosts', () => {
    expect(JOBS['bwl-qualifying-totals']?.schedule).toBe('25 7 * * *');
    const pages = (href: string) =>
      new URL(BWL_CHAMPIONSHIP_PAGES).searchParams
        .get('slug')
        ?.split(',')
        .map((slug) => ({
          slug,
          content: {
            rendered:
              '<div data-eh-countdown="2027-02-19 09:00:00"></div><div class="bwl-ai"><a class="bwl-ai__dl" href="/results.pdf">Results</a>' +
              (slug === 'english-age-group-championships' ? '<a class="bwl-ai__dl" href="' + href + '">Qualification Information</a>' : '') +
              '</div>',
          },
        }));
    expect(britishTotalsFiles(pages(link), '2026-12-21')).toEqual([age]);
    expect(britishTotalsFiles(pages(link), '2027-03-04')).toEqual([]);
    expect(() => britishTotalsFiles(pages('https://unrelated.example/current.pdf'), '2026-12-21')).toThrow('unexpected qualification link');
    expect(() => britishTotalsFiles([], '2026-12-21')).toThrow('expected one championship');
  });

  it('keeps both totals when a table continues on the next page, excluding the U10 and U12 class lists', () => {
    const totals = parseBritishTotals(age, ageBook);
    expect(totals.eventName).toBe('2027 English Age Group Championships');
    expect(totals.rows).toHaveLength(64);
    expect(totals.rows).toContainEqual({ gender: 'Men', ageCategory: 'U23', weightClass: '60kg', qualifyingTotal: 160, invitationTotal: 219 });
    expect(totals.rows).toContainEqual({ gender: 'Women', ageCategory: 'U17', weightClass: '77+kg', qualifyingTotal: 102, invitationTotal: 166 });
    expect(() =>
      parseBritishTotals(
        age,
        ageBook.map((p) => p.flatMap((l) => (l === 'Women' ? ['105kg 150 125 160 140', l] : [l]))),
      ),
    ).toThrow('extra classes');
    expect(() => parseBritishTotals(age, ageBook.slice(0, 2))).toThrow('incomplete');
    expect(() =>
      parseBritishTotals(
        age,
        ageBook.map((p) => p.map((line) => line.replace('214 145', '100 145'))),
      ),
    ).toThrow('invitation');
  });

  it('rejects a different year, class cycle, repeated class, incorrect event or shifted column', () => {
    expect(() => parseBritishTotals({ ...university, year: 2028 }, bucs)).toThrow('year');
    expect(() => parseBritishTotals(age, bucs)).toThrow('event');
    const change = (weight: string) => bucs.map((page) => page.map((line) => line.replace(/^49kg/, weight)));
    expect(() => parseBritishTotals(university, change('48kg'))).toThrow('class');
    expect(() => parseBritishTotals(university, change('53kg'))).toThrow('duplicate');
    expect(() => parseBritishTotals(university, change('49kg 102'))).toThrow('columns');
    const entries = parseBritishTotals(university, bucs);
    expect(entries.rows).toHaveLength(16);
    expect(entries.rows[0]).toEqual({ gender: 'Women', ageCategory: 'University', weightClass: '49kg', qualifyingTotal: 93 });
  });

  it('stores all Masters groups and stops before senior entry quotas', () => {
    const file = { ...age, title: 'England Championships' };
    const rows = parseBritishTotals(file, [
      ['England Championships', '4 December 2027', 'Qualification System – Senior Weightlifters'],
      ['Category (Women) Total Category (Men) Total', ...minimums, 'Category Field Size Category Field Size', ...minimums],
    ]).rows;
    expect(rows).toHaveLength(16);
    const blocks = (['Men', 'Women'] as const).flatMap((g) => [
      Array.from({ length: 11 }, (_, i) => g[0] + String(35 + i * 5)).join(' ') + '+',
      ...classes[g].map((c) => c + ' kg 154 146 136 129 118 102 93 81 67 53 43'),
    ]);
    const masters = parseBritishTotals(file, [['England Masters Championships', '4 December 2027', 'Qualification System – Masters Weightlifters'], blocks]);
    expect(masters.eventName).toBe('2027 England Masters Championships');
    expect(masters.rows).toHaveLength(176);
    expect(masters.rows.at(-1)).toMatchObject({ ageCategory: 'Masters 85', qualifyingTotal: 43, weightClass: '86+kg' });
  });

  it('checks separate invitation and minimum columns by weight, even where the PDF repeats the preceding class label', () => {
    const title = 'British Age Group Championships';
    const joint = ['U20 U23 U20 U23', ...classes.Men.map((c, i) => c + 'kg 201 210 ' + classes.Women[i] + 'kg 144 150')];
    const split = ['Men U15 Men U17 Women U15 Women U17', ...men.map((m, i) => (m + ' ' + women[i]).replaceAll(' 90 ', ' ').replaceAll(' 102', ''))];
    const parse = (book: string[]) => parseBritishTotals({ ...age, title }, [['2027 ' + title, 'Qualification System'], joint, joint, book, split]);
    expect(parse(split).rows).toHaveLength(64);
    expect(() => parse(split.map((line) => line.replace('+69kg', '69kg')))).toThrow('mismatched');
  });

  it('will not delete a class, erase an invitation or modify a same-name USAW event', async () => {
    const { ctx, rows } = fakeMutationCtx();
    const write = handlerOf(replaceQualifyingTotalSet);
    const { eventName, rows: published } = parseBritishTotals(age, ageBook);
    const usa = { eventName, rows: [{ gender: 'Men', ageCategory: 'U20', weightClass: '60kg', qualifyingTotal: 150 }] };
    await write(ctx, usa);
    const args = { eventName, rows: published, federation: 'BWL' };
    await expect(write(ctx, args)).resolves.toMatchObject({ inserted: 64 });
    await expect(write(ctx, args)).resolves.toMatchObject({ unchanged: 64 });
    await expect(write(ctx, { ...args, rows: published.slice(1) })).rejects.toThrow('remove British qualifying');
    await expect(write(ctx, { ...args, rows: published.map((r) => ({ ...r, invitationTotal: undefined })) })).rejects.toThrow('invitation');
    expect(rows('qualifying_totals')).toHaveLength(65);
  });
});
