import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { categoryLabel, owlcmsPdfResults, owlcmsResults, owlcmsXlsxResults, type OwlcmsResult, type TableLine } from '../../convex/scrapers/parse/owlcms';
import type { Cell } from '../../convex/lib/xlsx';

const PDF_TOLERANCE = 14;

const fixture = <T>(name: string): T => JSON.parse(readFileSync(join(__dirname, 'fixtures', name), 'utf8'));
const pdfFixture = (name: string) => owlcmsResults(fixture<TableLine[]>(name), PDF_TOLERANCE);
const named = (results: readonly OwlcmsResult[], name: string) => results.find((result) => result.name === name);

describe('categoryLabel', () => {
  it.each([
    ['SR W 48', "Senior Women's 48kg"],
    ['JR F 58', "Junior Women's 58kg"],
    ['YTH M 94+', "Under 17 Men's 94+kg"],
    ['YOUTH M >94', "Under 17 Men's 94+kg"],
    ['JUVI F 44', "Under 15 Women's 44kg"],
    ['M 88', "Open Men's 88kg"],
    ['OPEN F 86+', "Open Women's 86+kg"],
    ['M65 >110', "Masters (65-69) Men's 110+kg"],
    ['F30 64', "Masters (30-34) Women's 64kg"],
    ['f45 71', "Masters (45-49) Women's 71kg"],
    ['J M 73', "Junior Men's 73kg"],
    ['JN F 59', "Junior Women's 59kg"],
    ['YT F 55', "Under 17 Women's 55kg"],
    ['JV F 49', "Under 15 Women's 49kg"],
    ['JV-JN M 55', "Open Men's 55kg"],
    ['OWG F >87', "Open Women's 87+kg"],
  ])('reads %s as %s', (category, label) => {
    expect(categoryLabel(category)).toBe(label);
  });

  it('refuses text that is not an owlcms category', () => {
    expect(categoryLabel('Senior - Women')).toBeNull();
    expect(categoryLabel('Total')).toBeNull();
    expect(categoryLabel('M21 81')).toBeNull();
  });
});

describe('owlcms results sheet', () => {
  const { title, date, results } = pdfFixture('owlcms-bc-spring-open-2026-lines.json');

  it('reads every lifter under the two-line header, missed attempts as negatives', () => {
    expect(title).toBe('2026 Spring Open');
    expect(date).toBeNull();
    expect(results.map((result) => result.name)).toEqual(['Eisley Chang', 'Amaya Atcheynum', 'Charlotte Agtarap', 'Chloe Hinz', 'Emily Zimmermann', 'Daisy Pushkarna']);
    expect(named(results, 'Charlotte Agtarap')).toEqual({
      name: 'Charlotte Agtarap',
      category: 'JR F 58',
      bodyWeight: 56.1,
      team: 'EBW',
      born: 2010,
      snatch1: 45,
      snatch2: 48,
      snatch3: 50,
      snatchBest: 50,
      cj1: 65,
      cj2: 67,
      cj3: -70,
      cjBest: 67,
      total: 117,
    });
  });
});

describe('owlcms results book', () => {
  const { date, results } = pdfFixture('owlcms-wch-senior-nationals-2026-lines.json');

  it('dates the meet by its last day, not by when the book was printed', () => {
    expect(date).toBe('2026-05-17');
  });

  it('keeps the team that comes before the category out of the name', () => {
    expect(named(results, 'Daisy HART')).toMatchObject({ team: 'Saskatc…', category: 'SR W 48', bodyWeight: 47.57, born: 1996, snatchBest: 73, cjBest: 87, total: 160 });
    expect(named(results, 'Ivy-Marie BUZINHANI-BRUSTELLO')).toMatchObject({ team: 'Québec', snatch2: -67, snatch3: 67 });
  });

  it('scores a lifter who missed every clean and jerk as zero', () => {
    expect(named(results, 'Jianne GUNGON')).toMatchObject({ snatchBest: 68, cj1: -86, cj2: -90, cj3: -90, cjBest: 0, total: 0 });
  });
});

describe('owlcms masters template', () => {
  const { title, results } = pdfFixture('owlcms-wchm-masters-2026-lines.json');

  it('takes the clean and jerk best from the column the template labels Snatch', () => {
    expect(title).toBe('2026 Canadian Master Championships');
    expect(results).toHaveLength(5);
    expect(named(results, 'Zee ALHASSAN')).toMatchObject({ category: 'W30 57', team: 'QUEBEC', born: 1995, snatchBest: 48, cj1: 58, cj2: -61, cj3: -61, cjBest: 58, total: 106 });
    expect(named(results, 'Micah CABANLIG')?.team).toBe('BRITISH COLUMBIA');
  });
});

describe('owlcms workbook', () => {
  const { title, date, results } = owlcmsXlsxResults(fixture<{ name: string; rows: Cell[][] }[]>('owlcms-ab-junior-provincials-2026-rows.json'));

  it('reads the meet name, the session date and negative missed attempts', () => {
    expect(title).toBe('YTH & JR Provincial Championships');
    expect(date).toBe('2026-01-31');
    expect(results).toEqual([
      expect.objectContaining({ name: 'Logan Leskiw', category: 'YTH M 56', bodyWeight: 55.3, team: 'VAL', born: 2009, snatchBest: 40, cjBest: 58, total: 98 }),
      expect.objectContaining({ name: 'Drew Camilleri', snatch1: -61, snatch2: 61, snatch3: -64, cj2: -85, total: 141 }),
    ]);
  });
});

describe('owlcmsResults', () => {
  it('reads nothing from a file without a results header', () => {
    const lines: TableLine[] = [[{ text: 'Rankings', x: 0 }], [{ text: 'SR W 48', x: 0 }, { text: 'Daisy Hart', x: 100 }]];
    expect(owlcmsResults(lines, PDF_TOLERANCE).results).toEqual([]);
  });

  it('reads a session date written year, day, month, and ignores one that is no day at all', () => {
    const header = fixture<TableLine[]>('owlcms-bc-spring-open-2026-lines.json');
    const dated = (text: string) => owlcmsResults([[{ text, x: 0 }], ...header], PDF_TOLERANCE).date;
    expect(dated('Start Time: 2019-30-03 09:00')).toBe('2019-03-30');
    expect(dated('Start Time: 2026-02-30 09:00')).toBeNull();
    expect(dated('Start Time: 1899-12-30 00:00')).toBeNull();
    expect(dated('2026-05-15 - 2026-05-17')).toBe('2026-05-17');
  });

  it('works out a best from the attempts when the sheet has no best column, and drops a lot number from a name', () => {
    const cell = (text: string, x: number) => ({ text, x });
    const lines: TableLine[] = [
      [cell('Snatch', 300), cell('Clean&Jerk', 500), cell('Total', 700)],
      [cell('Last Name', 0), cell('First Name', 100), cell('Cat.', 200), cell('B.W.', 240), cell('Born', 280), cell('1', 300), cell('2', 340), cell('3', 380), cell('1', 500), cell('2', 540), cell('3', 580), cell('Total', 700)],
      [cell('14 Amundrud', 0), cell('Heather', 100), cell('F 49', 200), cell('48.6', 240), cell('2001', 280), cell('43', 300), cell('47', 340), cell('(50)', 380), cell('62', 500), cell('65', 540), cell('(68)', 580), cell('112', 700)],
    ];
    expect(owlcmsResults(lines, PDF_TOLERANCE).results).toEqual([
      expect.objectContaining({ name: 'Heather Amundrud', category: 'F 49', snatch3: -50, snatchBest: 47, cjBest: 65, total: 112 }),
    ]);
  });

  it.each([
    ['Aspenbrook Tamsinfield Ivo-Merle', 'Ivo-Merle Aspenbrook Tamsinfield'],
    ['Aspenbrook-Tamsinfield, Ivo Merle', 'Ivo Merle Aspenbrook-Tamsinfield'],
  ])('splits a name that runs into the first name column at its comma, or at the word nearest to the column (%s)', (printed, name) => {
    const run = (text: string, x: number, end = x + text.length * 4.5) => ({ text, x, end });
    const page = [
      [run('SNATCH', 400), run('CLEAN & JERK', 540), run('TOTAL', 700)],
      [run('Lot', 32), run('Last Name', 49), run('First Name', 139), run('Cat.', 205), run('B.W.', 248), run('Team', 292), run('Born', 344), run('1', 380), run('2', 410), run('3', 440), run('Best', 466), run('Rank', 492), run('1', 524), run('2', 556), run('3', 588), run('Best', 620), run('Rank', 650), run('Total', 700), run('Rank', 740)],
      [run('57', 32), run(printed, 49.4, 179), run('SR F 45', 205), run('44,91', 248), run('GÉANTS', 292), run('2010', 344), run('59', 380), run('(61)', 406), run('(62)', 435), run('59', 466), run('1', 496), run('70', 524), run('74', 556), run('(76)', 584), run('74', 620), run('1', 652), run('133', 700), run('1', 742)],
    ].map((runs, y) => ({ y, text: runs.map(({ text }) => text).join(' '), runs }));
    expect(owlcmsPdfResults([page]).results).toEqual([expect.objectContaining({ name, category: 'SR F 45', cj1: 70, total: 133 })]);
  });

  it('keeps one row per lifter and category when a book repeats a lifter', () => {
    const lines = fixture<TableLine[]>('owlcms-bc-spring-open-2026-lines.json');
    expect(owlcmsResults([...lines, ...lines.slice(2)], PDF_TOLERANCE).results).toHaveLength(6);
  });
});
