import { fileFormat } from '../../convex/scrapers/lib/fileFormat';
import { BC_PROVINCIALS_2026, WCH_EDITIONS } from '../../convex/lib/wchEditions';
import { utils, write } from 'xlsx';
import type { Cell, Sheet } from '../../convex/lib/xlsx';
import { isValidIsoDate } from '../../convex/lib/validation';
import type { PdfLine } from '../../convex/scrapers/lib/pdf';
import { readLegacyWorkbook } from '../../convex/scrapers/lib/wchLegacyWorkbook';
import { owlcmsResults, owlcmsXlsxResults, categoryLabel, type TableLine } from '../../convex/scrapers/parse/owlcms';
import { parseWchArchive, parseOnArchive, parseOnChallenges } from '../../convex/scrapers/parse/wchArchives';
import { readWchBook, readWchWorkbook } from '../../convex/scrapers/parse/wchBooks';
import { pdfCells } from '../../convex/scrapers/parse/wchColumns';
import { documentDay, findDate, seasonDate } from '../../convex/scrapers/parse/wchDates';
import type { ResultFile } from '../../convex/scrapers/parse/wchListings';
import { resultPages } from '../../convex/scrapers/parse/wchPages';
import { meetIdentity, storedResults } from '../../convex/scrapers/parse/wchResults';

const meet = { meet: 'Test Open', date: '2024-05-19', eventId: 'wch-20240519-test' };
const file: ResultFile = { source: 'ab', url: 'https://example.org/book.pdf', date: null, title: 'Combined Results', format: 'pdf' };
const rows = (matrix: Cell[][]) => storedResults(owlcmsXlsxResults([{ name: 'Scores', rows: matrix }]).results, meet);
const tableLine = (columns: number[], cells: Cell[]): TableLine => cells.map((text, i) => ({ text: String(text), x: columns[i] ?? 0 }));
const pageLine = (text: string, y: number): PdfLine => ({ text, y, runs: [{ text, x: 20, end: 50 }] });

describe('historical WCH results', () => {
  it('reads a province only from an explicit province column or a field of provincial teams', () => {
    const names = ['Ann Lee', 'Pat Roy', 'Lou Cross', 'Alex Snow'];
    const affiliations = (label: string, teams: string[]) =>
      rows([
        ['Name', 'YOB', label, 'Gender', 'Weight CAT', 'BWT', 1, 2, 3, 'Best', 1, 2, 3, 'Best', 'TOTAL', 'RANK'],
        ...teams.map((team, index) => [names[index] ?? '', 1985, team, 'F', 'S 55', 50, 30, 35, 35, 35, 40, 45, 45, 45, 80, index + 1]),
      ]).map((row) => row.wchProvince);
    expect(affiliations('Prov.', ['QC', 'AB', 'Other'])).toEqual(['Québec', 'Alberta', undefined]);
    expect(affiliations('Team', ['Quebec', 'ON'])).toEqual(['Québec', 'Ontario']);
    expect(affiliations('Équipe', ['QC-B', 'B-C', 'ON.', 'Guest'])).toEqual(['Québec', 'British Columbia', 'Ontario', undefined]);
    expect(affiliations('Club', ['BC', 'ON'])).toEqual([undefined, undefined]);
    expect(affiliations('Team', ['BC', 'Barbell Club'])).toEqual([undefined, undefined]);
    expect(affiliations('Team', ['BC', 'British Columbia'])).toEqual([undefined, undefined]);
  });

  it.each([
    ['Y 67', 'M', "Under 17 Men's 67kg"],
    ['J89', 'M', "Junior Men's 89kg"],
    ['S109+', 'M', "Senior Men's 109+kg"],
    ['JR58', 'F', "Junior Women's 58kg"],
    ['SR58', 'F', "Senior Women's 58kg"],
    ['JR 58kg', 'F', "Junior Women's 58kg"],
    ['U13 YTH F 58', 'F', "Under 13 Women's 58kg"],
    ['M 81 (40-44)', 'F', "Masters (40-44) Women's 81kg"],
    ['M109+ (35-39)', 'M', "Masters (35-39) Men's 109+kg"],
    ['87kg+ Masters 40-44', 'F', "Masters (40-44) Women's 87+kg"],
    ['55kg Youth/Junior', 'F', "Under 17 Women's 55kg"],
    ['Female 76kg Senior', 'F', "Senior Women's 76kg"],
    ['Junior  Female75kg', 'F', "Junior Women's 75kg"],
    ['Masters Female 58kg', 'F', "Masters Women's 58kg"],
    ['105+M', 'M', "Masters Men's 105+kg"],
    ['77 M', 'M', "Open Men's 77kg"],
  ])('reads the published Saskatchewan class %s without inventing an age band', (category, sex, age) => {
    const header = ['Name', 'YOB', 'CLUB', 'Gender', 'Weight CAT', 'BWT', 1, 2, 3, 'Best', 1, 2, 3, 'Best', 'TOTAL', 'RANK'];
    const results = rows([header, ['Ann Lee', 1985, 'Team', sex, category, 50, 30, 35, 35, 35, 40, 45, 45, 45, 80, 1]]);
    expect(results).toEqual([expect.objectContaining({ age, snatchBest: 35, cjBest: 45, total: 80 })]);
    expect(results[0]?.snatch2).toBeUndefined();
  });

  it('preserves the published bests without assigning a sign to attempts marked only by colour in the Harvest Open layout', () => {
    const results = rows([
      ['Name', 'Club', 'Gender', 'YOB', 'Category', 'Body Weight', 'Snatch', '', '', '', 'Clean & Jerk', '', '', '', 'Total', 'Place', 'Sinclair'],
      ['', '', '', '', '', '', 1, 2, 3, 'Best', 1, 2, 3, 'Best'],
      ['Alex Lee', 'Team', 'M', 1980, '77', 75.5, 67, 70, 70, 70, 80, -85, 85, 85, 155, 1, 200],
    ]);
    expect(results[0]).toMatchObject({ snatchBest: 70, cjBest: 85, total: 155, cj2: -85 });
    expect(results[0]?.snatch2).toBeUndefined();
  });

  it('does not borrow a neighbouring club cell for a missing province in a PDF', () => {
    const columns = [10, 70, 134, 200, 230, 290, 350, 410, 475];
    const header = tableLine(columns, ['Surname', 'Firstname', 'Cat.', 'Club', 'Prov.', 'B.W.', 'Snatch', 'CJ', 'Total']);
    const data = tableLine(columns, ['Ray', 'Sam', 'JR M 65', 'ON', 'QC', 63, 80, 105, 185]);
    const read = (row: TableLine) => owlcmsResults([header, row], 18).results;
    expect(read(data)).toMatchObject([{ team: 'ON', province: 'Québec' }]);
    expect(read(data.filter((cell) => cell.x !== 230))[0]).not.toHaveProperty('province');
  });

  it('combines only consistent provincial evidence before dropping repeated categories', () => {
    const header = ['Surname', 'Firstname', 'Cat.', 'Prov.', 'YOB', 'B.W.', 'Snatch', 'CJ', 'Total'];
    const senior = ['Lee', 'Ann', 'SR F 55', 'QC', 2005, 54, 60, 70, 130];
    const junior = ['Lee', 'Ann', 'JR F 55', '', '', 54, 60, 70, 130];
    for (const pair of [[senior, junior], [junior, senior]]) {
      expect(rows([header, ...pair])).toMatchObject([{ age: "Junior Women's 55kg", wchProvince: 'Québec', wchBirthYear: 2005 }]);
    }
    for (const [province, year] of [['ON', 2005], ['QC', 2002], ['ON', 2002]]) {
      const conflict = ['Lee', 'Ann', 'SR F 55', province ?? '', year ?? '', 54, 60, 70, 130];
      expect(rows([header, senior, conflict])[0]).not.toHaveProperty('wchProvince');
      expect(rows([header, senior, conflict])[0]?.wchAffiliationConflict).toBe(true);
    }
    const a = owlcmsXlsxResults([{ name: 'Open', rows: [header, senior] }]).results;
    const b = owlcmsXlsxResults([{ name: 'Junior', rows: [header, junior] }]).results;
    expect(storedResults([...a, ...b], meet)).toMatchObject([{ age: "Junior Women's 55kg", wchProvince: 'Québec', wchBirthYear: 2005 }]);
    expect(storedResults([...a, ...b.map((row) => ({ ...row, born: 2003 }))], meet)[0]).not.toHaveProperty('wchProvince');
    const different = ['Lee', 'Ann', 'SR F 55', 'ON', 2002, 53, 60, 71, 131];
    for (const pair of [[senior, different], [different, senior]]) {
      const [kept] = rows([header, ...pair]);
      expect(kept).not.toHaveProperty('wchProvince');
      expect(kept).not.toHaveProperty('wchBirthYear');
      const parsed = pair.flatMap((row) => owlcmsXlsxResults([{ name: 'Open', rows: [header, row] }]).results);
      expect(storedResults(parsed, meet)[0]).not.toHaveProperty('wchProvince');
    }
  });

  it('leaves October Senior and Masters tabs out of the verified December Junior workbook', () => {
    const hash = WCH_EDITIONS.find(({ title }) => title === '2020 Saskatchewan Junior Provincial Championships')?.hashes[0];
    if (!hash) throw new Error('missing junior championship workbook');
    const sheets = ['Female YJR', 'Male YJRM', 'Male Master', 'Senior FemaleMale', 'Masters FemaleMale'].map((name, index) => ({
      name, rows: [['Surname', 'Firstname', 'Cat.', 'Snatch', 'CJ', 'Total'], ['Lee', ['Alex', 'Blair', 'Casey', 'Drew', 'Evan'][index] ?? '', 'F 55', 30, 40, 70]],
    }));
    const book = { ...file, source: 'sk', format: 'xlsx' } as const;
    expect(readWchWorkbook(book, hash, sheets)[0]?.parsed.results.map((result) => result.name)).toEqual(['Alex Lee', 'Blair Lee']);
    expect(() => readWchWorkbook(book, hash, sheets.slice(1))).toThrow('missing Saskatchewan');
  });

  it('uses the explicit month in a two-day slash range in either a listing or a results header', () => {
    const text = 'Spring Open June 8/9/2024';
    expect(findDate(text, () => null)).toEqual({ date: '2024-06-09', index: 12, length: 13 });
    expect(documentDay('Spring Open 2025-04-18/19', null)).toBe('2025-04-19');
    expect(documentDay('2025-04-18/19 and 2025-04-26/27', null)).toBe('2025-04-27');
    expect(documentDay('April 5/6/2025', null)).toBe('2025-04-06');
    expect(documentDay('February 28/30/2025', null)).toBeNull();
    expect(findDate('March 12/11/2025', () => null)).toBeNull();
  });

  it.each(['Printed:', 'Print Date:', 'Generated', 'owlcms 66.0.1', 'File created', 'Creation Date', 'Export Date', ''])('ignores a timestamp in a different cell from its %s label', (label) => {
    const footer = [label, '2024-06-05 08:45', ...(label.startsWith('owlcms') ? ['Page 1 of 3'] : [])];
    const parse = (head: string[][]) => owlcmsXlsxResults([{ name: 'Results', rows: [...head, footer] }]).date;
    expect(parse([])).toBeNull();
    expect(parse([['Date :', '2024-06-02']])).toBe('2024-06-02');
    expect(parse([['Session F1', 'Start Time:', '2024-06-02 08:30']])).toBe('2024-06-02');
    expect(parse([['https://example.org/', 'DATE :', '8/20/16']])).toBe('2016-08-20');
  });

  it.each(['Pesée', 'Début', 'Debut', 'Weigh in time', 'Weigh-in time', 'Start Time'])('reads the same session day with %s in either cell', (label) => {
    const stamp = '2024-06-07 12:30';
    for (const row of [[label, stamp], [label + ': ' + stamp]]) {
      expect(owlcmsXlsxResults([{ name: 'Results', rows: [row] }]).date).toBe('2024-06-07');
    }
  });

  it.each(['2026-01-31T10:01:31Z', '2026/01/31 10:01', '1/31/2026 10:01', 'January 31, 2026 10:01'])(
    'keeps the official day of the meet when a header contains an unlabelled timestamp %s',
    (stamp) => {
      const parse = (row: string[]) => owlcmsXlsxResults([{ name: 'Results', rows: [row] }]);
      const listing = { ...file, date: '2026-01-23' };
      for (const row of [[stamp], ['Date:', 'Results 2026-01-31.pdf']]) {
        expect(parse(row).date).toBeNull();
        expect(meetIdentity(listing, parse(row))?.date).toBe(listing.date);
      }
      expect(parse(['Date:', stamp]).date).toBe('2026-01-31');
    },
  );

  it.each(['Uploaded on', 'Uploaded:', 'Last modified', 'Date of publication', 'Published on', 'Mise à jour', 'Date de publication', 'Imprimé le', 'IMPRIMÉ', 'Imprimée', 'Imprime\u0301', 'Généré le', 'Modifié le', 'Publié le', 'Créée le'])(
    'does not use a %s date as the date of a competition',
    (label) => {
      for (const header of [[label + ' April 12, 2025'], [label, 'Date:', '2025-04-12']]) {
        const parsed = owlcmsXlsxResults([{ name: 'Results', rows: [header] }]);
        expect(parsed.date).toBeNull();
        expect(meetIdentity(file, parsed)).toBeNull();
        expect(meetIdentity({ ...file, date: '2025-04-06' }, parsed)?.date).toBe('2025-04-06');
      }
    },
  );

  it('preserves open-ended Masters groups and rejects an unsupported age range', () => {
    const header = ['Surname', 'Firstname', 'Cat.', 'Snatch', 'CJ', 'Total'];
    const results = rows([header, ['Lee', 'Ann', 'Masters Female 55kg (70+)', 30, 40, 70], ['Doe', 'Alex', 'Masters Female 55kg (70-79)', 30, 40, 70]]);
    expect(results.map((row) => row.age)).toEqual(["Masters (70+) Women's 55kg"]);
  });

  it.each([
    ['', ' (40-44)', '40-44'],
    ['', ' (70+)', '70+'],
    [' (70+)', ' (70-74)', '70-74'],
  ])('keeps the most specific published Masters category across %s and %s in either order', (broad, narrow, band) => {
    const header = ['Surname', 'Firstname', 'Cat.', 'Snatch', 'CJ', 'Total'];
    const entry = (suffix: string) => ['Lee', 'Ann', 'Masters Female 55kg' + suffix, 30, 40, 70];
    for (const pair of [[broad, narrow], [narrow, broad]]) {
      expect(rows([header, ...pair.map(entry)]).map((row) => row.age)).toEqual(["Masters (" + band + ") Women's 55kg"]);
    }
  });

  it('keeps separate results and signed attempts for two lifters with identical names, weights and bests in different gender divisions', () => {
    const results = rows([
      ['Last Name', 'First Name', 'Cat.', 'B.W.', 1, 2, 3, 'Best', 1, 2, 3, 'Best', 'Total'],
      ['Lee', 'Alex', 'JR M 55', 54.6, 40, -50, 50, 50, 60, 70, -72, 70, 120],
      ['Lee', 'Alex', 'SR F 55', 54.6, 45, 50, -52, 50, -65, 65, 70, 70, 120],
    ]);
    expect(results.map((r) => [r.age, r.snatch1, r.cj1])).toEqual([
      ["Junior Men's 55kg", 40, 60],
      ["Senior Women's 55kg", 45, -65],
    ]);
  });

  it('keeps the stated best and total when the only attempt at that best is marked as a miss', () => {
    const results = rows([
      ['Last Name', 'First Name', 'Cat.', 'B.W.', 1, 2, 3, 'Best', 'Rank', 1, 2, 3, 'Best', 'Total'],
      ['Lee', 'Alex', 'SR F 55', 54.6, 40, 45, -50, 50, 1, 65, -70, 70, 70, 120],
    ]);
    expect(results[0]).toMatchObject({ snatch1: undefined, snatch2: undefined, snatch3: undefined, snatchBest: 50, snatchRank: 1, cj1: 65, cj2: -70, cj3: 70, total: 120 });
  });

  it('reads a compound surname and a separated class marker on both versions of a club sheet', () => {
    const header = tableLine([54, 115, 162, 219, 267, 350, 396, 451], ['MALE/FEMALE', 'Surname', 'FIRSTNAME', 'CAT', 'BWT', 'Snatch', 'CJ', 'Total']);
    const parsed = owlcmsResults(
      [
        header,
        tableLine([63, 112, 126, 168, 218, 225, 265, 350, 396, 451], ['Female', 'Van', 'Lee', 'Ann', 'F', 55, 54.2, 45, 60, 105]),
        header,
        tableLine([63, 107, 168, 218, 265, 350, 396, 451], ['Female', 'Van Lee', 'Ann', 'F 55', 54.2, 45, 60, 105]),
      ],
      18,
    );
    expect(storedResults(parsed.results, meet)).toEqual([expect.objectContaining({ name: 'Ann Van Lee', age: "Open Women's 55kg", bodyWeight: 54.2, total: 105 })]);
  });

  it('reads legacy BIFF8 cells including signed attempts and uses only the published best lifts in unsigned columns', () => {
    const workbook = utils.book_new();
    const header = ['mem.', 'Lot', 'Name', 'Y o B', 'CLUB', 'Gender', 'CAT', 'BWT', 1, 2, 3, 'Best', 1, 2, 3, 'Best', 'TOTAL', 'RANK'];
    const row = [1, 1, 'Lee, Ann', 2002, 'Club', 'F', 'Junior Female 48kg', 47.5, 35, 38, 40, 38, 45, 47, -48, 47, 85, 1];
    const masters = [2, 2, 'Rae, Bea', 1981, 'Other', 'F', 'Masters Female 55kg (35-39)', 53, 35, 38, 40, 38, 45, 47, -48, 47, 85, 2];
    utils.book_append_sheet(workbook, utils.aoa_to_sheet([header, row, masters]), 'Session');
    const raw: unknown = write(workbook, { bookType: 'biff8', type: 'array' });
    if (!(raw instanceof ArrayBuffer)) throw new Error('expected BIFF bytes');
    const bytes = new Uint8Array(raw);
    expect(fileFormat(bytes)).toBe('xls');
    const parsed = readWchWorkbook({ ...file, format: 'xls', title: '2018 Open' }, 'ordinary', readLegacyWorkbook(bytes));
    const results = storedResults(parsed[0]?.parsed.results ?? [], meet);
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({
      name: 'Ann Lee',
      age: "Junior Women's 48kg",
      bodyWeight: 47.5,
      snatch1: undefined,
      snatchBest: 38,
      cj1: undefined,
      cj3: -48,
      cjBest: 47,
      total: 85,
    });
    expect(results[1]?.age).toBe("Masters (35-39) Women's 55kg");
    expect(fileFormat(bytes.slice(0, 6))).toBeNull();
    expect(() => readLegacyWorkbook(new Uint8Array(8 * 1024 * 1024 + 1))).toThrow('larger than');
  });

  it('keeps a full name and both bests in a four-cell summary only when the total agrees', () => {
    const results = rows([['Name', 'Snatch', 'CJ', 'Total'], ['Ann Lee', 45, 60, 105], ['Bea Cho', 45, 60, 100]]);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ name: 'Ann Lee', snatchBest: 45, cjBest: 60, total: 105, snatch1: undefined, cj1: undefined });
  });

  it('does not treat podium placings as numbered attempt headers on summary rows', () => {
    const results = rows([
      ['Name', 'Cat.', 'Snatch', 'Rank', 'CJ', 'Rank', 'Total', 'Rank'],
      ['Sam Doe', 'M 73', 100, 1, 120, 1, 220, 1],
      ['Pat Lee', 'M 73', 90, 2, 110, 2, 200, 2],
    ]);
    expect(results.map((row) => [row.name, row.snatchBest, row.cjBest, row.total, row.cj1])).toEqual([
      ['Sam Doe', 100, 120, 220, undefined],
      ['Pat Lee', 90, 110, 200, undefined],
    ]);
  });

  it('recognizes numbered kilogram headers beside columns labeled in pounds', () => {
    const results = rows([
      ['Name', 'Cat.', '', '', '', '', '', '', '', '', '', '', '', '', '', '', 'Total'],
      ['', '', 1, '1 (LBS)', 2, '2 (LBS)', 3, '3 (LBS)', 'Best', 1, '1 (LBS)', 2, '2 (LBS)', 3, '3 (LBS)', 'Best'],
      ['Sam Doe', 'M 73', 90, 198, 95, 209, -100, -220, 95, 110, 243, -120, -265, 120, 265, 120, 215],
    ]);
    expect(results[0]).toMatchObject({ snatch3: -100, snatchBest: 95, cj2: -120, cjBest: 120, total: 215 });
  });

  it('requires the highest successful signed attempts to add up when no bests are published', () => {
    const results = rows([
      ['Name', 'Cat.', 1, 2, 3, 1, 2, 3, 'Total'],
      ['Ann Lee', 'SR F 55', 40, 45, 50, 60, 65, 70, 100],
      ['Bea Cho', 'SR F 55', 40, 45, -50, 60, 65, 70, 115],
    ]);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ name: 'Bea Cho', snatchBest: 45, cjBest: 70, total: 115, snatch3: -50 });
  });

  it('keeps the uniquely supported bests in BC session books whose missed attempts are shown by styling', () => {
    const results = rows([
      ['Session', 'Lot', 'Start', 'Name', 'Team', 'DOB', 'Sex', 'Class', 'BW', '', '', '', '', '', '', '', '', 'Total'],
      ['', '', '', '', '', '', '', '', '', 1, 2, 3, 'Rank', 1, 2, 3, 'Rank'],
      [1, 20, 1, 'Ann Lee', 'NS', 1987, 'F', 55, 54.9, 57, 60, 63, 4, 71, 74, 75, 2, 135],
      [1, 21, 2, 'Bea Cho', 'BC', 1990, 'F', 55, 54.6, 50, 55, 60, 1, 70, 75, 80, 3, 130],
    ]);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ name: 'Ann Lee', snatchBest: 60, cjBest: 75, total: 135, snatch1: undefined, cj3: undefined });
  });

  it('aligns right-justified attempts under wide labels without treating the body weight as a lift', () => {
    const header = tableLine([57, 88, 205, 323, 353, 389, 440, 491, 542, 570, 600, 630, 662], ['Class', 'Name', 'Club', 'YOB', 'BW', 'Snatch 1', 'Snatch 2', 'Snatch 3', 'CJ 1', 'CJ 2', 'CJ 3', 'Total', 'Rank']);
    const line = tableLine([72, 88, 205, 324, 372, 422, 469, 520, 553, 584, 612, 639, 681], [94, 'Ann Lee', 'Club A', 1984, 91, 50, '55x', '55x', 70, 75, 80, 130, 3]);
    expect(owlcmsResults([header, line], 18).results[0]).toMatchObject({ bodyWeight: 91, snatch1: 50, snatch2: -55, snatch3: -55, total: 130 });
  });

  it('keeps the first snatch blank when the adjacent weigh-in is closer than the matching tolerance', () => {
    const columns = [50, 100, 145, 180, 196, 212, 228, 244, 260, 276, 292, 308, 324];
    const header = tableLine(columns, ['Last Name', 'First Name', 'Cat.', 'B.W.', 1, 2, 3, 'Best', 1, 2, 3, 'Best', 'Total']);
    const line = tableLine(columns, ['Lee', 'Ann', 'F 55', 54, 54, 55, 60, 60, 70, 75, -80, 75, 135]);
    const read = (row: TableLine) => owlcmsResults([header, row], 18).results[0];
    expect(read(line)).toMatchObject({ bodyWeight: 54, snatch1: 54, snatch2: 55, snatch3: 60 });
    expect(read(line.filter((cell) => cell.x !== 196))).toMatchObject({ bodyWeight: 54, snatch1: null, snatch2: 55, snatch3: 60 });
  });

  it('separates Blue Mountain sessions, keeping a joined miss and leaving an unlabelled session without a gender', () => {
    const book = { ...file, title: 'Blue Mountain Open' };
    const hash = '608a73d92941f7f927541103d1dbebf86cde73baf10433c8215d6e38d5d1156e';
    const session = (title: string, name: string) => [
      pageLine(title, 0),
      pageLine('LOT NAME Age Province CLASS BDW SN SN SN C&J C&J C&J TOTAL FORMULA TOTAL', 1),
      { text: name, y: 2, runs: [name, '24', '77', '76.5', 'x70', '70 x78', '100', '105', 'x111', '175', '1.2', '210'].map((text, x) => ({ text, x, end: x + 1 })) },
    ];
    const pages = [session('Session 1- Men', '36 Pat Lee'), session('Session 2', '14 Ann Roy')];
    const parsed = readWchBook(book, hash, pages)[0]?.parsed;
    expect(parsed?.results[0]).toMatchObject({ name: 'Pat Lee', category: 'M 77', snatch1: -70, snatch2: 70, snatch3: -78, total: 175 });
    expect(parsed?.results[1]).toMatchObject({ name: 'Ann Roy', category: '77kg', born: null, total: 175 });
    expect(() => readWchBook(book, hash, [[]])).toThrow('session columns');
  });

  it('accepts a summary without a birth year and leaves unknown attempts, body weight and gender absent', () => {
    const header = ['Last Name', 'First Name', 'Cat.', 'SNATCH', 'C & J', 'TOTAL'];
    const fromSheet = rows([header, ['LEE', 'Ann', 58, 60, 75, 135], ['Jones', 'Jo', 58, 50, 75, 155], ['Blank', 'No', 58, '', 65, 0]]);
    expect(fromSheet[0]).toMatchObject({ age: '58kg', name: 'Ann Lee', snatchBest: 60, cjBest: 75, total: 135, bodyWeight: undefined, cj1: undefined });
    expect(fromSheet).toHaveLength(1);
  });

  it.each(['F 58', 'JR F 58'])('preserves signed attempts and the narrowest division across sheets in either order (%s)', (division) => {
    const summary = {
      name: 'Summary',
      rows: [
        ['Last Name', 'First Name', 'Cat.', 'SNATCH', 'C & J', 'TOTAL'],
        ['Lee', 'Ann', 'F 58', 60, 75, 135],
      ],
    };
    const detail = {
      name: 'Results',
      rows: [
        ['Last Name', 'First Name', 'Cat.', 'B.W.', 1, 2, 3, 'Best', 1, 2, 3, 'Best', 'Total'],
        ['Lee', 'Ann', division, 57.5, 55, -60, 60, 60, 70, 75, -78, 75, 135],
      ],
    };
    for (const sheets of [
      [summary, detail],
      [detail, summary],
    ]) {
      const results = storedResults(owlcmsXlsxResults(sheets).results, meet);
      const age = division === 'F 58' ? "Open Women's 58kg" : "Junior Women's 58kg";
      expect(results).toEqual([
        expect.objectContaining({ name: 'Ann Lee', age, bodyWeight: 57.5, snatch1: 55, snatch2: -60, snatch3: 60, cj1: 70, cj2: 75, cj3: -78, total: 135 }),
      ]);
    }
  });

  it.each([
    { rounded: 58, jerks: [70, 75, -78], best: 75, total: 135 },
    { rounded: '', jerks: [-70, -75, -78], best: 0, total: 0 },
  ])('keeps the precise bodyweight and signed series across summaries with a total of $total', ({ rounded, jerks, best, total }) => {
    const labels = ['Last Name', 'First Name', 'Cat.', 'B.W.'];
    const athlete = ['Lee', 'Ann', 'F 58'];
    const summary = { name: 'Summary', rows: [[...labels, 'SNATCH', 'C & J', 'TOTAL'], [...athlete, rounded, 60, best, total]] };
    const detail = {
      name: 'Results',
      rows: [
        [...labels, 1, 2, 3, 'Best', 1, 2, 3, 'Best', 'Total'],
        [...athlete, 57.6, 55, -60, 60, 60, ...jerks, best, total],
      ],
    };
    for (const sheets of [[summary, detail], [detail, summary]]) {
      expect(storedResults(owlcmsXlsxResults(sheets).results, meet)).toEqual([
        expect.objectContaining({ bodyWeight: 57.6, snatch1: 55, snatch2: -60, snatch3: 60, cj1: jerks[0], cj2: jerks[1], cj3: jerks[2], total }),
      ]);
    }
  });

  it('recognizes Québec summaries in French and separates Genre from a full name', () => {
    const columns = [74, 243, 295, 350, 393, 456];
    const parsed = owlcmsResults(
      [
        tableLine(columns, ['FEMMES']),
        tableLine(columns, ['48 kg']),
        tableLine(columns, ['NOMS', 'PROV.', 'NAIS.', 'ARR.', 'É.-JETÉ', 'TOTAL']),
        tableLine([74, 252, 299, 366, 409, 472], ['Ann Lée', 'QC', 1990, 60, 70, 130]),
      ],
      18,
    );
    expect(storedResults(parsed.results, meet)[0]).toMatchObject({ name: 'Ann Lée', age: "Open Women's 48kg", total: 130 });
    expect(
      rows([
        ['Nom', 'Genre', 'Cat.', 'Poids', 'Arr.', 'E.-J.', 'Total'],
        ['Ann Lée', 'F', 58, '57,40', 60, 70, 130],
      ])[0],
    ).toMatchObject({ name: 'Ann Lée', age: "Open Women's 58kg", bodyWeight: 57.4 });
  });

  it('keeps the rank between lift blocks out of the attempts and total, including record annotations', () => {
    const columns = [53, 72, 109, 140, 155, 167, 186, 205, 216, 228, 238, 248, 264, 277, 289, 299, 310, 322, 334];
    const header = tableLine(columns, ['Lot', 'Last Name', 'First Name', 'Cat.', 'B.W.', 'Team', 'Born', 1, 2, 3, 'Max', 'Rank', 1, 2, 3, 'Max', 'Rank', 'Total', 'Rank']);
    const result = tableLine(columns, [1, 'Lee', 'Ann', 'F 55', 53, 'AB', 2000, 40, 42, '(45)', 42, 1, 50, '52x', 55, '55*', 2, '97*', 1]);
    expect(owlcmsResults([header, result], 18).results[0]).toMatchObject({ name: 'Ann Lee', snatchBest: 42, snatch3: -45, cj1: 50, cj2: -52, cj3: 55, cjBest: 55, total: 97 });
    for (const omitted of [[12], [12, 16]]) {
      const partial = result.filter((_, index) => !omitted.includes(index));
      expect(owlcmsResults([header, partial], 18).results[0]).toMatchObject({ snatchRank: 1, cj1: null, cj2: -52, cj3: 55, cjBest: 55, total: 97 });
    }
  });

  it('reads adjacent parenthesized misses in one PDF run without taking the snatch rank as a clean and jerk', () => {
    const columns = [52, 115, 212, 302, 350, 403, 431, 459, 488, 521, 540, 568, 600, 631, 664, 687];
    const header = tableLine(columns, ['Lot', 'Last Name', 'First Name', 'Cat.', 'B.W.', 1, 2, 3, 'Max', 'Rank', 1, 2, 3, 'Max', 'Rank', 'Total']);
    const result = [
      ...tableLine(columns, [47, 'Roy', 'Alex', 'M 73', 72.08, 106, 110, 112, 112, 3]),
      ...pdfCells({ text: '(132) (136)', x: 540, end: 592 }),
      ...tableLine(columns.slice(12), [136, 136, 4, 248]),
    ];
    expect(owlcmsResults([header, result], 18).results[0]).toMatchObject({ snatchRank: 3, cj1: -132, cj2: -136, cj3: 136, cjBest: 136, total: 248 });
    expect(pdfCells({ text: '132 (136)', x: 540, end: 592 })).toHaveLength(1);
  });

  it('keeps a number followed by a separate dash in its attempt column without inventing the third attempt', () => {
    const columns = [52, 115, 212, 302, 350, 403, 431, 459, 488, 521, 540, 568, 600, 631, 664, 687];
    const header = tableLine(columns, ['Lot', 'Last Name', 'First Name', 'Cat.', 'B.W.', 1, 2, 3, 'Max', 'Rank', 1, 2, 3, 'Max', 'Rank', 'Total']);
    const row = [
      ...tableLine(columns, [3, 'Lee', 'Eve', 'F 71', 70.5, 78]),
      ...pdfCells({ text: '80 -', x: 431, end: 469 }),
      ...tableLine(columns.slice(8), [80, 1, 97, 98, 100, 100, 1, 180]),
    ];
    expect(owlcmsResults([header, row], 18).results[0]).toMatchObject({ snatch1: 78, snatch2: 80, snatch3: null, snatchBest: 80, cjBest: 100, total: 180 });
    expect(pdfCells({ text: '-51 -', x: 100, end: 140 }).map((cell) => cell.text)).toEqual(['-51', '-']);
    expect(pdfCells({ text: '80-85', x: 100, end: 140 })).toHaveLength(1);
  });

  it('does not append a division or gender to the name, or count an open-ended Masters band twice', () => {
    const header = ['Div', 'Lot', 'Surname', 'Firstname', 'Cat', 'BWT', 'Club', 'Snatch', 'Best CJ', 'Total'];
    const results = rows([
      header,
      ['Junior', 'Female', 'LEE', 'Ann', 55, 54, 'Club', 35, 40, 75],
      ['', 1, 'Doe', 'Alex', 'F70+ 55', 54, 'Club', 30, 35, 65],
      ['', 2, 'Doe', 'Alex', 'F75 55', 54, 'Club', 30, 35, 65],
    ]);
    expect(results.map((r) => [r.name, r.age])).toEqual([
      ['Ann Lee', "Junior Women's 55kg"],
      ['Alex Doe', "Masters (75-79) Women's 55kg"],
    ]);
    expect(categoryLabel('F70+ 55')).toBe("Masters (70+) Women's 55kg");
  });
});

describe('Canadian archives and editions', () => {
  it('reads the final day from the official schedule, ignoring unrelated links, youth rankings and international books', () => {
    const event = (title: string) =>
      `<div class="events__month-event"><h2 class="events__month-event--title">${title}</h2><div class="events__month-event--date">May 18-19, 2024</div><div class="events__month-event--results"><a href="/senior.pdf https://weightliftingcanada.ca/jr.pdf">Results</a><a href="javascript:fake.pdf">Ignored</a><a href="https://drive.google.com/data.pdf?attachauth=private">Temporary</a></div></div>`;
    expect(parseWchArchive(event('World Championships'))).toEqual([]);
    const files = parseWchArchive(event('Canadian Senior Championships / Championnats Canadiens') + event('Canadian Senior Championships'));
    expect(files.slice(0, 2)).toEqual(
      ['senior', 'jr'].map((name) => ({
        url: `https://weightliftingcanada.ca/${name}.pdf`,
        title: 'Canadian Senior Championships',
        date: '2024-05-19',
        source: 'national',
        format: 'pdf',
      })),
    );
    expect(files.filter((f) => f.title.includes('Senior'))).toHaveLength(2);
    const archive = '<div><h3>2024 Canadian Masters</h3><p>July 13 &amp; 14</p><p><a href="/m.pdf">Results</a><a href="/r.pdf">Rankings</a></p></div>';
    expect(parseOnArchive(archive, 'https://www.onweightlifting.ca/masters')).toEqual([
      { url: 'https://www.onweightlifting.ca/m.pdf', date: '2024-07-14', title: '2024 Canadian Masters Championships', source: 'ontarioArchive', format: 'pdf' },
    ]);
    expect(parseOnChallenges('<a href="/c.pdf">Club Challenge</a><a href="/t.pdf">Technical Package</a>')).toEqual([
      expect.objectContaining({ source: 'clubChallenge', date: null, url: 'https://www.onweightlifting.ca/c.pdf' }),
    ]);
  });

  it('only applies the legacy Ontario date order to its own matching competition header and season', () => {
    const book: ResultFile = { ...file, source: 'on', title: '2015 Fall Classic' };
    const page = [pageLine('COMPETITION : Fall Classic', 5), pageLine('SITE : Variety Village CITY : Toronto', 15), pageLine('DATE : 11/07/15 - 11/08/15 ORGANIZER : OWA', 25)];
    const day = (source: ResultFile, lines = page) => readWchBook(source, 'edition', [lines])[0]?.parsed.date;
    expect(day(book)).toBe('2015-11-08');
    expect(day({ ...book, source: 'mb' })).toBeNull();
    expect(day({ ...book, title: '2016 Fall Classic' })).toBeNull();
    expect(day(book, page.slice(1))).toBeNull();
    expect(day({ ...book, date: '2015-07-11' })).toBeNull();
  });

  it('uses the final day of a published date range without combining unrelated dates', () => {
    for (const text of ['06/15/2023 - 06/18/2023', '15 juin 2023 au 18 juin 2023', '15-06-2023 to 18-06-2023', '2023-06-15 – 2023-06-18']) {
      const parsed = owlcmsXlsxResults([{ name: 'Results', rows: [['Date :', text]] }], 2023);
      expect(parsed.date).toBe('2023-06-18');
    }
    expect(findDate('Open 2023-06-15 - 2023-06-18', () => null)).toEqual({ date: '2023-06-18', index: 5, length: 23 });
    expect(findDate('Open 06/15/2023 - 06/18/2023', () => null)).toEqual({ date: '2023-06-18', index: 5, length: 23 });
    expect(documentDay('06/15/2023 Printed 06/18/2023', null)).toBe('2023-06-15');
    expect(documentDay('03/04/2023 - 04/05/2023', null)).toBeNull();
  });

  it('keeps exact dates tied to one edition, and never dates a competition from an upload, print stamp, or filename in a header', () => {
    const hashes = new Set<string>();
    for (const edition of WCH_EDITIONS) {
      expect(isValidIsoDate(edition.date)).toBe(true);
      expect(new URL(edition.evidence).protocol).toMatch(/^https?:$/);
      for (const hash of edition.hashes) {
        expect(hash).toMatch(/^[a-f0-9]{64}$/);
        expect(hashes.has(hash)).toBe(false);
        hashes.add(hash);
        expect(meetIdentity(file, { date: null, title: null }, hash)).toMatchObject({ date: edition.date, title: edition.title });
      }
    }
    const unverified = owlcmsXlsxResults([{ name: 'Meet', rows: [['Printed: April 3, 2022'], ['Meet_2023-12-23.xlsxCompetition Information'], ['Page 1']] }]);
    expect(meetIdentity({ ...file, title: '2022 Winter Open' }, unverified, 'changed')).toBeNull();
    expect(documentDay('20/01/2018', null)).toBe('2018-01-20');
    expect(documentDay('Spring Open 20/01/2018', null)).toBe('2018-01-20');
    expect(documentDay('Final Results 2/8/2020', null)).toBeNull();
    expect(documentDay('Final Results 2/2/2020', null)).toBe('2020-02-02');
    expect(documentDay('2-18-2020', null)).toBe('2020-02-18');
    expect(findDate('Final Results 2/8/2020', () => null)).toBeNull();
    for (const date of ['03/04/2023', '03-04-2023', 'Print Date: 2023-06-01']) {
      const parsed = owlcmsXlsxResults([{ name: 'Meet', rows: [[date]] }]);
      expect(meetIdentity(file, parsed, 'new')).toBeNull();
      expect(meetIdentity({ ...file, date: '2023-04-03' }, parsed, 'new')?.date).toBe('2023-04-03');
    }
    expect(documentDay('2020 #3 September 18/19/20', null)).toBe('2020-09-20');
    expect(documentDay('2020 #4 NOV 7/8/9', 2020)).toBe('2020-11-09');
    expect(documentDay('1900-01-01', null)).toBeNull();
    expect(documentDay('January 1, 1900', 2025)).toBeNull();
    expect(seasonDate('1900-01-01', '2024-2025')).toBeNull();
    expect(documentDay('1er février 2025', null)).toBe('2025-02-01');
    expect(documentDay('2025-02-29', null)).toBeNull();
    expect(documentDay('45292', null)).toBeNull();
    expect(documentDay('45292', null, true)).toBe('2024-01-01');
    expect(seasonDate('August 21st to 23rd', '2025/2026 CC#4')).toBe('2026-08-23');
    expect(seasonDate('October 5', '2024/2026')).toBeNull();
  });

  it('uses the last scheduled day, including a stale cover date, and rejects copied schedules from another year', () => {
    const scheduled = (cover: string, session: string, year: number) =>
      owlcmsXlsxResults(
        [
          {
            name: 'Competition',
            rows: [
              ['Date :', cover],
              ['Group F1', 'Start Time: ' + session + ' 09:00'],
            ],
          },
        ],
        year,
      ).date;
    expect(scheduled('1/4/2023', '2023-02-04', 2023)).toBe('2023-02-04');
    expect(scheduled('2026-03-28', '2026-05-30', 2026)).toBe('2026-05-30');
    expect(scheduled('2023-12-16', '2024-06-29', 2024)).toBe('2024-06-29');
    expect(scheduled('2022-11-19', '2020-11-19', 2022)).toBe('2022-11-19');
    expect(meetIdentity({ ...file, title: '2021 Open' }, { date: '2009-05-01', title: null })).toBeNull();
  });

  it('distinguishes Q-masters age bands from weight classes and ignores notes in name columns', () => {
    const header = ['Sort', 'Nom', 'Prénom', 'Cat.', 'Poids', 'Arr.', 'É.-J.', 'Total'];
    const results = rows([header, ['W30', 'Q-masters'], ['N/A', 'Lee', 'Ann', 'W30', 58, 55, 67, 122], [2, 'Doe GUEST', 'Beth [B]', 'W30', 65, 51, 65, 116]]);
    expect(results.map((row) => [row.name, row.age])).toEqual([
      ['Ann Lee', "Masters (30-34) Women's"],
      ['Beth Doe', "Masters (30-34) Women's"],
    ]);
    expect(categoryLabel('U10 M >0')).toBe("Under 10 Men's");
    expect(categoryLabel('W 30')).toBe("Open Women's 30kg");
  });

  it('leaves membership fragments and guest or national status out of split names while retaining nicknames', () => {
    const header = ['# Fed.', 'Sort', 'Nom', 'Prénom', '', 'Cat.', 'Poids', 'Arr.', 'É.-J.', 'Total'];
    const results = rows([
      header,
      ['IO)', 74, 'Lee', 'Ann', '', 'F 58', 56, 55, 67, 122],
      ['INVITÉ', 75, 'Li', 'Bea', '', 'F 58', 55, 51, 65, 116],
      [12, 76, 'Patel', 'Jo', 'Guest Lifter', 'M 69', 65, 40, 58, 98],
      [13, 77, 'Doe', 'Ben (Nat.)', '', 'M 69', 66, 41, 58, 99],
      [14, 78, 'Smith-\u00ad‐Jones', 'Jon (Jay)', '', 'M 69', 66, 42, 58, 100],
      [15, 79, 'Cho', 'Sam', 'INV', 'M 69', 68, 42, 58, 100],
      [16, 80, 'Fox', 'Kim INV', '', 'F 58', 56, 55, 67, 122],
      ['AFF.', 'TAS', 'Name', 'Given Name', '', 'Cat.', 'B.W.', 'Snatch', 'C & J', 'Total'],
      ['MEM', 81, 'Young', 'Eli', '', 'M 69', 65, 40, 58, 98],
    ]);
    expect(results.map((row) => row.name)).toEqual(['Ann Lee', 'Bea Li', 'Jo Patel', 'Ben Doe', 'Jon (Jay) Smith-Jones', 'Sam Cho', 'Kim Fox', 'Eli Young']);
  });

  it('reads a weigh-in beside a club name but never infers a missing one from a neighbouring class', () => {
    const columns = [100, 185, 250, 288, 319, 390, 450, 520];
    const labels = tableLine(columns, ['Last Name', 'First Name', 'Cat', 'B.W.', 'Team', 'Snatch', 'C & J', 'Total']);
    const joined = tableLine([100, 185, 250, 288, 390, 450, 520], ['Lee', 'Ann', 'F 58', '56,5 1855 Barbell', 45, 65, 110]);
    const split = tableLine([100, 185, 250, 283, 290, 390, 450, 520], ['Cho', 'Sam', 'M 86+', '138.80', 'WL Club', 70, 92, 162]);
    const absent = tableLine([100, 185, 250, 290, 390, 450, 520], ['Li', 'Bea', 'F 58', 'WL Club', 41, 60, 101]);
    expect(owlcmsResults([labels, joined, split, absent], 18).results.map((row) => row.bodyWeight)).toEqual([56.5, 138.8, null]);
    const closeHeader = tableLine([100, 185, 270, 286, 303, 370, 440], ['Last Name', 'First Name', 'Cat.', 'B.W.', 'Snatch', 'C & J', 'Total']);
    const noWeight = tableLine([100, 185, 270, 303, 370, 440], ['Lee', 'Ann', '58', 45, 65, 110]);
    const noWeightBesideSnatch = tableLine([100, 185, 270, 301, 370, 440], ['Li', 'Bea', 'F 58', 45, 65, 110]);
    expect(owlcmsResults([closeHeader, noWeight, noWeightBesideSnatch], 18).results.map((row) => row.bodyWeight)).toEqual([null, null]);
    const noClass = tableLine([100, 185, 286, 303, 370, 440], ['Lee', 'Ann', 56, 45, 65, 110]);
    expect(owlcmsResults([closeHeader, noClass], 18).results.map((row) => row.category)).not.toContain('56');
  });

  const pdfRow = (cells: string[]) => ({
    text: cells.join(' '),
    runs: cells.map((text, i) => ({ text, x: 100 * i, end: 100 * i + 80 })),
  });

  it('handles the repeated women’s heading over the junior men only in the March BC provincial book', () => {
    const book = { ...file, title: BC_PROVINCIALS_2026.title };
    const page = [
      pdfRow(["Women's Results"]),
      pdfRow(['Name', 'Cat.', 'Snatch', 'CJ', 'Total']),
      pdfRow(['Ann Lee', 'JR 58', '45', '65', '110']),
      pdfRow(['Sam Doe', 'JR 60', '55', '75', '130']),
      pdfRow(['Pat Roy', 'SR M 71', '60', '75', '135']),
    ];
    const grades = (hash: string) => readWchBook(book, hash, [page])[0]?.parsed.results.map((row) => categoryLabel(row.category));
    expect(grades(BC_PROVINCIALS_2026.hashes[0] ?? '')).toEqual(["Junior Women's 58kg", "Junior Men's 60kg", "Senior Men's 71kg"]);
    expect(grades('new-edition')).not.toContain("Junior Men's 60kg");
  });

  it('corrects misleading name headers only in the verified edition and keeps names joined to lot numbers', () => {
    const page = [pdfRow(['Lot', 'Surname', 'Firstname', 'Cat', 'Snatch', 'C & J', 'Total']), pdfRow(['3', 'Ann', 'Lee', 'F 58', '45', '65', '110'])];
    const book = { ...file, title: '2014 Blue Mountain Open' };
    const name = (hash: string) => readWchBook(book, hash, [page])[0]?.parsed.results[0]?.name;
    expect(name('2aa4539dececdd7f04a92456433fa454f860776556f4210886ca225aef1cce2e')).toBe('Ann Lee');
    expect(name('new-edition')).toBe('Lee Ann');
    const labels = tableLine([60, 120, 230, 300, 370, 440], ['Lot', 'Name', 'Cat', 'Snatch', 'C & J', 'Total']);
    const joined = tableLine([58, 230, 300, 370, 440], ['004 DOE  Beth', 'F 58', 45, 65, 110]);
    expect(owlcmsResults([labels, joined], 18).results[0]?.name).toBe('Beth DOE');
  });

  it('uses the document date to disambiguate a shared Québec URL', () => {
    const listing = { ...file, title: 'First', date: '2022-04-02', alternatives: [{ title: 'Second', date: '2023-04-02' }] };
    expect(meetIdentity(listing, { title: null, date: null })).toBeNull();
    expect(meetIdentity(listing, { title: null, date: '2023-04-02' })).toMatchObject({ title: 'Second', date: '2023-04-02' });
    expect(meetIdentity({ ...listing, alternatives: undefined }, { title: null, date: '2022-02-04' })).toMatchObject({ date: '2022-04-02' });
  });

  it('separates competitions in one PDF and refuses to apply page boundaries to a revised book', () => {
    const hash = 'af99e00754bc6616e651093c703f041de3148b5be55b5c2f9c8849fd497711af';
    const pages = Array.from({ length: 12 }, () => [pageLine('Header', 10)]);
    const parts = readWchBook(file, hash, pages);
    expect(parts.map((part) => part.file.url)).toEqual([file.url, file.url + '#page=4', file.url + '#page=7', file.url + '#page=10']);
    expect(new Set(parts.map((part) => part.contentHash)).size).toBe(4);
    expect(parts[1]?.parsed).toMatchObject({ title: '2019 Atlantic Cup', date: '2019-03-30' });
    expect(() => readWchBook(file, 'changed', pages)).toThrow('boundaries');
    expect(() => readWchBook(file, hash, pages.slice(0, 5))).toThrow('incomplete');
  });

  it('splits the Alberta workbook by competition, supplies the missing total heading, and does not date an undated sheet', () => {
    const book: ResultFile = { ...file, format: 'xlsx', title: 'Other Comps without Dedicated Files' };
    const hash = 'd9fdb3e95ea4ec042408672e86e0a81fead2474b044479fefd1f622fa2c8559d';
    const sheets: Sheet[] = ['2013 senior nats', '2014 ross shep', '2013 ofp'].map((name) => ({
      name,
      rows: [
        ['Last Name', 'First Name', 'CAT.', 'Snatch', 'C & J', '', 'RANK'],
        ['Lee', 'Ann', 'F48', 35, 45, 80, 1],
      ],
    }));
    const parts = readWchWorkbook(book, hash, sheets);
    expect(parts.map((p) => p.parsed.date)).toEqual(['2013-05-19', '2014-04-17', null]);
    expect(parts.map((p) => p.parsed.results[0]?.total)).toEqual([80, 80, 80]);
    expect(parts[1]?.file.url).toBe(file.url + '#sheet=10');
    expect(meetIdentity(file, { title: null, date: null }, parts[1]?.contentHash)).toMatchObject({ date: '2014-04-17', title: '2014 Ross Shep' });
    expect(meetIdentity(file, { title: null, date: null }, parts[2]?.contentHash)).toBeNull();
    expect(() => readWchWorkbook(book, 'changed', sheets)).toThrow('boundaries');
    expect(() => readWchWorkbook(book, hash, [{ name: 'Other', rows: [] }])).toThrow('unrecognized');
  });

  it('joins split PDF columns by unambiguous vertical position only', () => {
    const names = [pageLine('Last Name First Name Cat. Born', 700), pageLine('Lee Ann', 660), pageLine('Cho Bea', 630)];
    const lifts = [pageLine('Snatch Clean&Jerk', 710), pageLine('1 2 3', 700), pageLine('30 40 50', 661), pageLine('20 30 40', 630)];
    const totals = [pageLine('Summary', 710), pageLine('Total Rank', 700), pageLine('100', 660), pageLine('90', 629), pageLine('85', 631)];
    expect(resultPages([names, lifts, totals])[0]?.map((row) => row.text)).toEqual(['Last Name First Name Cat. Born 1 2 3 Total Rank', 'Lee Ann 30 40 50 100']);
    expect(resultPages([names, lifts])).toEqual([names, lifts]);
  });
});
