import { utils, write } from 'xlsx';
import type { Cell, Sheet } from '../../convex/lib/xlsx';
import { isValidIsoDate } from '../../convex/lib/validation';
import type { PdfLine } from '../../convex/scrapers/lib/pdf';
import { readLegacyWorkbook } from '../../convex/scrapers/lib/wchLegacyWorkbook';
import { owlcmsResults, owlcmsXlsxResults, categoryLabel, type TableLine } from '../../convex/scrapers/parse/owlcms';
import { parseWchArchive, parseOnArchive, parseOnChallenges } from '../../convex/scrapers/parse/wchArchives';
import { readWchBook, readWchWorkbook } from '../../convex/scrapers/parse/wchBooks';
import { documentDay, seasonDate } from '../../convex/scrapers/parse/wchDates';
import { WCH_EDITIONS } from '../../convex/scrapers/parse/wchEditions';
import type { ResultFile } from '../../convex/scrapers/parse/wchListings';
import { resultPages } from '../../convex/scrapers/parse/wchPages';
import { fileFormat, meetIdentity, storedResults } from '../../convex/scrapers/parse/wchResults';

const meet = { meet: 'Test Open', date: '2024-05-19', eventId: 'wch-20240519-test' };
const file: ResultFile = { source: 'ab', url: 'https://example.org/book.pdf', date: null, title: 'Combined Results', format: 'pdf' };
const rows = (matrix: Cell[][]) => storedResults(owlcmsXlsxResults([{ name: 'Scores', rows: matrix }]).results, meet);
const tableLine = (columns: number[], cells: Cell[]): TableLine => cells.map((text, i) => ({ text: String(text), x: columns[i] ?? 0 }));
const pageLine = (text: string, y: number): PdfLine => ({ text, y, runs: [{ text, x: 20, end: 50 }] });

describe('historical WCH results', () => {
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

  it('accepts a summary without a birth year and leaves unknown attempts, body weight and gender absent', () => {
    const header = ['Last Name', 'First Name', 'Cat.', 'SNATCH', 'C & J', 'TOTAL'];
    const fromSheet = rows([header, ['LEE', 'Ann', 58, 60, 75, 135], ['Jones', 'Jo', 58, 50, 75, 155], ['Blank', 'No', 58, '', 65, 0]]);
    expect(fromSheet[0]).toMatchObject({ age: '58kg', name: 'Ann Lee', snatchBest: 60, cjBest: 75, total: 135, bodyWeight: undefined, cj1: undefined });
    expect(fromSheet).toHaveLength(1);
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
    expect(parts[1]?.file.url).toBe(file.url + '#sheet=2');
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
