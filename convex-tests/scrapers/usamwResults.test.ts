import {
  checkUsamwRows,
  inferWeightCategory,
  normalizeResultName,
  parseUsamwRows,
  slugEventId,
  usamwRowProblems,
  type PdfWord,
} from '../../convex/scrapers/parse/usamwResults';
import { itemAt } from '../../convex/lib/json';

function line(y: number, texts: string[], xs?: number[]): PdfWord[] {
  return texts.map((text, i) => ({ text: text.replace(/\*$/, ''), x: xs ? itemAt(xs, i) : 20 + i * 40, y, isRed: text.endsWith('*') }));
}

const Q_MASTERS_COLUMNS = [20, 40, 80, 130, 200, 290, 330, 360, 390, 420, 450, 480, 510, 540, 580];
const Q_MASTERS_WITH_ONE_LIFTER = [
  ...line(10, ['Age', 'Group', 'W70']),
  ...line(20, ['1', '113', 'PASKIEWICZ', 'Lynn', 'Unattached', '66.20', '70', '38', '40*', '40*', '48', '50', '52', '90', '266.665'], Q_MASTERS_COLUMNS),
];

describe('USAMW result PDFs (port of usamw_results.py)', () => {
  it('normalizes names, classes and event ids', () => {
    expect(normalizeResultName('GUNTHER Susan')).toBe('Susan Gunther');
    expect(normalizeResultName("O'NEIL MARY Anne (ADT2)")).toBe("Anne O'neil Mary");
    expect(normalizeResultName('SOLO')).toBeNull();
    expect(normalizeResultName('FARROW Jason ADT2')).toBe('Jason Farrow');
    expect(normalizeResultName('ADT2 FARROW Jason')).toBe('Jason Farrow');
    expect(normalizeResultName('GILLSON Susan ADT')).toBe('Susan Gillson');
    expect(normalizeResultName('LOVE Samantha [ADT2]')).toBe('Samantha Love');
    expect(normalizeResultName('ADTKINS Mary')).toBe('Mary Adtkins');
    expect(inferWeightCategory('W70', 66.2, '2026-07-09')).toBe('69');
    expect(inferWeightCategory('M40', 72.1, '2026-08-01')).toBe('75');
    expect(inferWeightCategory('M40', 120, '2026-07-09')).toBe('110+');
    expect(slugEventId(' 2026 Elite Invitational ', '2026-07-09')).toBe('2026-elite-invitational-2026-07-09');
  });

  it('reads the QMasters attempt table, red attempts negative and the class from body weight', () => {
    const page = [
      ...Q_MASTERS_WITH_ONE_LIFTER,
      ...line(30, ['2', '123', 'SOUTHARD', 'Marlene', 'Boise', '66.64', '73', '30', '33*', '34*', '40', '-', '46', '76', '242.260'], Q_MASTERS_COLUMNS),
    ];
    const rows = parseUsamwRows([page], '2026 Elite Invitational', '2026-07-09').rows.map(({ row }) => row);
    expect(rows.map((r) => [r.name, r.age, r.bodyWeight, r.snatch1, r.snatch2, r.snatch3, r.snatchBest, r.cj2, r.cjBest, r.total])).toEqual([
      ['Lynn Paskiewicz', "Women's Masters (70-74) 69kg", 66.2, 38, -40, -40, 38, 50, 52, 90],
      ['Marlene Southard', "Women's Masters (70-74) 69kg", 66.64, 30, -33, -34, 30, 0, 46, 76],
    ]);
    expect(rows[0]).toMatchObject({ eventId: '2026-elite-invitational-2026-07-09', federation: 'USAMW', date: '2026-07-09', adaptive: false });
  });

  it('prefers the per-class tables when a PDF has them', () => {
    const page = [
      ...line(10, ['Age', 'Group', 'M40', 'Weight', 'Category', '88']),
      ...line(20, ['1', '7', 'SMITH', 'John', 'USA', '87.5', '41', '100', '105*', '105', '130', '135', '140*', '240']),
    ];
    const rows = parseUsamwRows([page], 'Meet', '2026-03-29').rows.map(({ row }) => row);
    expect(rows.map((r) => [r.name, r.age, r.snatch2, r.snatchBest, r.cj3, r.cjBest, r.total])).toEqual([['John Smith', "Men's Masters (40-44) 88kg", -105, 105, -140, 135, 240]]);
  });

  it('anchors the class table on the body weight past a stray lot or club number (#385)', () => {
    const page = [
      ...line(10, ['Age', 'Group', 'W65', 'Weight', 'Category', '77']),
      ...line(20, ['1', '9', 'TRIVIZ', 'Dolores', 'USA', '5150', '74.50', '69', '40', '43', '46*', '48', '51*', '51*', '91']),
    ];
    const rows = parseUsamwRows([page], '2026 USA Masters Nationals', '2026-03-29').rows.map(({ row }) => row);
    expect(rows.map((r) => [r.name, r.bodyWeight, r.snatch1, r.snatch3, r.snatchBest, r.cj1, r.cjBest, r.total])).toEqual([
      ['Dolores Triviz', 74.5, 40, -46, 43, 48, 48, 91],
    ]);
    expect(checkUsamwRows(parseUsamwRows([page], 'Meet', '2026-03-29')).rejected).toEqual([]);
  });

  it('rejects impossible rows with their PDF line, and refuses a PDF whose misses were not read (#385)', () => {
    const page = [
      ...line(10, ['Age', 'Group', 'M45', 'Weight', 'Category', '88']),
      ...line(20, ['1', '3', 'MACARAEG', 'Frederick', 'USA', '12', '84', '48', '50', '53', '55', '65', '68', '70', '117']),
      ...line(30, ['2', '4', 'SMITH', 'John', 'USA', '87.5', '41', '100', '105*', '105', '130', '135', '140*', '240']),
    ];
    const anchored = checkUsamwRows(parseUsamwRows([page], 'Meet', '2026-03-29'));
    expect(anchored.rows.map((r) => r.name)).toEqual(['John Smith']);
    expect(anchored.rejected).toEqual([
      {
        name: 'Frederick Macaraeg',
        line: '1 3 MACARAEG Frederick USA 12 84 48 50 53 55 65 68 70 117',
        problems: ['body weight 12', 'total 70 is not snatch 53 + clean & jerk 68'],
      },
    ]);
    expect(anchored.missesUndetected).toBe(false);

    const panAm = [
      ...line(10, ['Age', 'Group', 'M35', 'Weight', 'Category', '94']),
      ...line(20, ['1', '5', 'DIROCHE', 'Neiky', 'DOM', '93.20', '36', '125', '130', '137', '160', '170', '176', '307']),
      ...line(30, ['2', '6', 'ALVAREZ', 'Anibal', 'ARG', '92.00', '38', '90', '95', '100', '115', '115', '115', '210']),
      ...line(40, ['3', '7', 'ROE', 'Sam', 'USA', '90.00', '39', '80', '85', '90', '100', '105', '110', '200']),
    ];
    const check = checkUsamwRows(parseUsamwRows([panAm], 'Pan Am', '2026-05-28'));
    expect(check.missesUndetected).toBe(true);
    expect(check.rejected.map((r) => r.name)).toEqual(['Neiky Diroche', 'Anibal Alvarez']);
  });

  it('names every placed line it could not read, whichever table the PDF has', () => {
    const classTable = [
      ...line(10, ['Age', 'Group', 'M40', 'Weight', 'Category', '88']),
      ...line(20, ['1', '7', 'SMITH', 'John', 'USA', '87.5', '41', '100', '105*', '105', '130', '135', '140*', '240']),
      ...line(30, ['2', '8', 'ROE', 'Sam', 'USA', '86.1', '42', '90', 'DNS', '100', '120', '125', '130', '230']),
      ...line(40, ['3', '9', 'LEE', 'Ann', 'USA', '85.0', '43', '80']),
      ...line(50, ['4', '10', 'POE', 'Eli', '84.0', '44', '80', '85', '90', '100', '105', '110', '200']),
      ...line(60, ['Rank', 'Lot', 'Name']),
      ...line(70, ['12', '2026']),
    ];
    const parsed = parseUsamwRows([classTable], 'Meet', '2026-03-29');
    expect(parsed.rows.map(({ row }) => row.name)).toEqual(['John Smith']);
    expect(parsed.unread).toEqual([
      { line: '2 8 ROE Sam USA 86.1 42 90 DNS 100 120 125 130 230', problem: 'not a number: DNS' },
      { line: '3 9 LEE Ann USA 85.0 43 80', problem: 'columns after the name: 3, not 9' },
      { line: '4 10 POE Eli 84.0 44 80 85 90 100 105 110 200', problem: 'no nationality before the numbers' },
    ]);
    expect(checkUsamwRows(parsed).unread).toEqual(parsed.unread);

    const qMasters = [
      ...Q_MASTERS_WITH_ONE_LIFTER,
      ...line(30, ['2', '123', 'SOUTHARD', 'Marlene', 'Boise', '66.64', '73', '30', '33*', '34*', '40', 'x', '46', '76', '242.260'], Q_MASTERS_COLUMNS),
      ...line(40, ['3', '124', 'DOWNS', 'Jane', 'Boise', '6664', '73', '30', '33', '34', '40', '42', '46', '80', '24226'], Q_MASTERS_COLUMNS),
    ];
    expect(parseUsamwRows([qMasters], 'Meet', '2026-07-09').unread.map(({ problem }) => problem)).toEqual(['not a number: x', 'no body weight in its column']);
  });

  it('names a placed line it cannot tie to a class, a lot or a full name, instead of guessing or skipping it', () => {
    const heading = line(10, ['Age', 'Group', 'M40', 'Weight', 'Category', '88']);
    const numbers = ['86.1', '42', '90', '95', '100', '120', '125', '130', '230'];
    const john = line(20, ['1', '7', 'SMITH', 'John', 'USA', ...numbers]);
    const read = (...pages: PdfWord[][]) => {
      const { rows, unread } = parseUsamwRows(pages, 'Meet', '2026-03-29');
      return { names: rows.map(({ row }) => row.name), problems: unread.map(({ problem }) => problem) };
    };
    const noHeading = 'no age group heading above it on its page';

    expect(read([...heading, ...john], line(20, ['2', '8', 'ROE', 'Sam', 'USA', ...numbers]))).toEqual({ names: ['John Smith'], problems: [noHeading] });
    expect(read([...heading, ...john, ...line(30, ['Age', 'Group', 'M40', 'Weight', 'Category', '>110']), ...line(40, ['1', '8', 'ROE', 'Sam', 'USA', ...numbers])])).toEqual({
      names: ['John Smith'],
      problems: ['the age group heading above it could not be read'],
    });
    expect(read([...heading, ...john, ...line(30, ['2', 'VAN', 'ROE', 'Sam', 'USA', ...numbers])])).toEqual({ names: ['John Smith'], problems: ['no lot number after the place'] });
    expect(read([...heading, ...john, ...line(30, ['2.', '10234', 'ROE', 'Sam', 'USA', ...numbers])])).toEqual({ names: ['John Smith', 'Sam Roe'], problems: [] });
    expect(read([...heading, ...john, ...line(30, ['Rank', 'Lot', 'Name', 'Weight', 'Category']), ...line(40, ['2', '8', 'ROE', 'Sam', 'USA', ...numbers])])).toEqual({
      names: ['John Smith', 'Sam Roe'],
      problems: [],
    });
    expect(read([...Q_MASTERS_WITH_ONE_LIFTER], line(20, ['2', '8', 'ROE', 'Sam', 'Unattached', '66.20', '70', '38', '40', '41', '48', '50', '52', '93', '266.6'], Q_MASTERS_COLUMNS))).toEqual({
      names: ['Lynn Paskiewicz'],
      problems: [noHeading],
    });
  });

  it('stores nobody under a heading it cannot read, and leaves out the ranked tables that are not results', () => {
    const john = [...line(10, ['Age', 'Group', 'M40', 'Weight', 'Category', '88']), ...line(20, ['1', '7', 'SMITH', 'John', 'USA', '87.5', '41', '100', '105', '110', '130', '135', '140', '250'])];
    const sam = line(40, ['2', '8', 'ROE', 'Sam', 'USA', '86.1', '42', '90', 'DNS', '100', '120', '125', '130', '230']);
    const read = (...pages: PdfWord[][]) => {
      const { rows, unread } = parseUsamwRows(pages, 'Meet', '2026-03-29');
      return { ages: rows.map(({ row }) => row.age), problems: unread.map(({ problem }) => problem) };
    };
    const men40 = "Men's Masters (40-44) 88kg";

    for (const heading of ['Age Group Open Weight Category Open', 'Age Group M40 Weight Category >110', 'Age Group W70', 'Age Group Open', 'Weight Category Open', 'Weight Category 94', 'Age Group - Weight Category -', 'Age Group : Weight Category :', 'Age Group', 'Weight Category', 'AgeGroup M45', 'AgeGroupM45', 'Age Groups M45', 'WeightCategory 94', 'AgeGroup M45 WeightCategory 94', 'Age-Group M45 Weight-Category 94', "Men's Age Group Open", "Men's Weight Category Open", "Men's Age Group Open Weight Category Open", '2026 Masters Age Group Men 45 Weight Category Open']) {
      expect(read([...john, ...line(30, heading.split(' ')), ...sam])).toEqual({ ages: [men40], problems: ['the age group heading above it could not be read'] });
    }
    expect(read([...john, ...line(30, ['AGE', 'GROUP', 'M45', 'WEIGHT', 'CATEGORY', '88']), ...line(40, ['1', '8', 'ROE', 'Sam', 'USA', '86.1', '42', '90', '95', '100', '120', '125', '130', '230'])]).ages).toEqual([
      men40,
      "Men's Masters (45-49) 88kg",
    ]);
    expect(read(john, sam)).toEqual({ ages: [men40], problems: ['no age group heading above it on its page'] });
    expect(
      read(john, [
        ...line(20, ['2', 'CANADA', '196', '1', '4', '2', '1', '1951.348']),
        ...line(30, ['1', 'ROE', 'Sam', 'USA', 'M85', '91', '61', '59.55', '33', '47', '80', '526.402']),
        ...line(40, ['1', '113', 'PASKIEWICZ', 'Lynn', 'W70', '66.20', '38', '52', '90', '266.665']),
      ]),
    ).toEqual({ ages: [men40], problems: [] });
  });

  it('ends a QMasters group at a heading it cannot read, and says why it could read no line', () => {
    const second = line(40, ['2', '8', 'ROE', 'Sam', 'Unattached', '66.20', '70', '38', '40', '41', '48', '50', '52', '93', '266.6'], Q_MASTERS_COLUMNS);
    for (const heading of ['Age Group Open', 'Age Group Men 40', 'Age Group M 40']) {
      const { rows, unread } = parseUsamwRows([[...Q_MASTERS_WITH_ONE_LIFTER, ...line(30, heading.split(' ')), ...second]], 'Meet', '2026-07-09');
      expect([rows.length, unread.map(({ problem }) => problem)]).toEqual([1, ['the age group heading above it could not be read']]);
    }
    const wholeWeight = line(20, ['1', '8', 'ROE', 'Sam', 'Unattached', '66', '70', '38', '40', '41', '48', '50', '52', '93', '266'], Q_MASTERS_COLUMNS);
    expect(parseUsamwRows([[...line(10, ['Age', 'Group', 'W70']), ...wholeWeight]], 'Meet', '2026-07-09').unread.map(({ problem }) => problem)).toEqual(['no body weight in its column']);
  });

  it('reads a tied place, and lists the lifters without one', () => {
    const result = (y: number, place: string, name: string) => line(y, [place, '8', name, 'Sam', 'USA', '86.1', '42', '90', '95', '100', '120', '125', '130', '230']);
    const page = [...line(10, ['Age', 'Group', 'M40', 'Weight', 'Category', '88']), ...result(20, '=2', 'ROE'), ...result(30, 'T2', 'POE'), ...result(40, '-', 'DOE'), ...result(50, 'DQ', 'LEE')];
    const parsed = parseUsamwRows([page], 'Meet', '2026-03-29');
    expect(parsed.rows.map(({ row }) => row.name)).toEqual(['Sam Roe', 'Sam Poe']);
    expect(parsed.unread).toEqual([]);
    expect(checkUsamwRows(parsed).unplaced).toEqual(['- 8 DOE Sam USA 86.1 42 90 95 100 120 125 130 230', 'DQ 8 LEE Sam USA 86.1 42 90 95 100 120 125 130 230']);
  });

  it('keeps a class open past the column names of its table', () => {
    const result = (y: number, place: string) => line(y, [place, '8', 'ROE', 'Sam', 'USA', '86.1', '42', '90', '95', '100', '120', '125', '130', '230']);
    for (const columns of ['Rank Lot Name Age Group Nat Weight Category Total', 'Rank Age Group Weight Category Body Weight', 'Age Group Name', 'Weight Category Snatch']) {
      const page = [...line(10, ['Age', 'Group', 'M40', 'Weight', 'Category', '88']), ...line(20, columns.split(' ')), ...result(30, '1')];
      expect(parseUsamwRows([page], 'Meet', '2026-03-29')).toMatchObject({ rows: [{ row: { age: "Men's Masters (40-44) 88kg" } }], unread: [] });
    }
  });

  it('reports a result whose place it does not know, and lists the lifters without one on a page with no heading', () => {
    const heading = line(10, ['Age', 'Group', 'M40', 'Weight', 'Category', '88']);
    const sam = ['8', 'ROE', 'Sam', 'USA', '86.1', '42', '90', 'DNS', 'DNS', '120', 'DNS', 'DNS', '210'];
    const read = (...pages: PdfWord[][]) => {
      const { unread, unplaced } = parseUsamwRows(pages, 'Meet', '2026-03-29');
      return { problems: unread.map(({ problem }) => problem), unplaced };
    };

    for (const place of [['2='], ['2T'], ['2nd'], ['=', '2']]) {
      expect(read([...heading, ...line(20, [...place, ...sam])])).toEqual({ problems: [`not a place: ${place[0]}`], unplaced: [] });
      expect(read(line(20, [...place, ...sam]))).toEqual({ problems: ['no age group heading above it on its page'], unplaced: [] });
    }
    const short = ['8', 'ROE', 'Sam', 'USA', '86.1', '42', '90', '120', '210'];
    const withoutLot = ['ROE', 'Sam', 'USA', '86.1', '42', '90', '95', '100', '120', '125', '130', '230'];
    const withItsAgeCode = ['8', 'ROE', 'Sam', 'W70', '66.20', '70', '38', '40', '41', '48', '50', '52', '93', '266.6'];
    for (const cells of [short, withoutLot, withItsAgeCode]) {
      expect(read([...heading, ...line(20, ['2=', ...cells])]).problems).toEqual(['not a place: 2=']);
      expect(read(line(20, ['2', ...cells])).problems).toEqual(['no age group heading above it on its page']);
      expect(read([...heading, ...line(20, ['-', ...cells])]).unplaced).toEqual([['-', ...cells].join(' ')]);
    }
    expect(read(line(20, ['DQ', ...sam]))).toEqual({ problems: [], unplaced: ['DQ 8 ROE Sam USA 86.1 42 90 DNS DNS 120 DNS DNS 210'] });
    expect(read([...heading, ...line(20, ['-', '9', 'LEE', 'Ann', 'USA'])])).toEqual({ problems: [], unplaced: ['- 9 LEE Ann USA'] });
  });

  it('names the lines of a PDF in which it could read none', () => {
    const page = [...line(10, ['Age', 'Group', 'M40', 'Weight', 'Category', '88']), ...line(20, ['1', '7', 'SMITH', 'John', 'USA', '87.5'])];
    expect(parseUsamwRows([page], 'Meet', '2026-03-29')).toEqual({ rows: [], unread: [{ line: '1 7 SMITH John USA 87.5', problem: 'columns after the name: 1, not 9' }], unplaced: [] });
  });

  it('finds body weights out of range and attempts that go down', () => {
    const row = itemAt(
      parseUsamwRows(
        [[...line(10, ['Age', 'Group', 'W70', 'Weight', 'Category', '69']), ...line(20, ['1', '2', 'DOWNS', 'Jane', 'USA', '970', '71', '40', '38', '42', '50', '52', '55', '97'])]],
        'Meet',
        '2026-03-29',
      ).rows,
      0,
    ).row;
    expect(usamwRowProblems(row)).toEqual(['body weight 970', 'snatch attempts 40, 38, 42 go down']);
  });

  it('finds the nationality past a bare ADT marker or a three-letter surname in a class table (#404)', () => {
    const page = [
      ...line(10, ['Age', 'Group', 'M40', 'Weight', 'Category', '88']),
      ...line(20, ['1', '7', 'FARROW', 'Jason', 'ADT', 'USA', '87.50', '41', '100', '105', '110', '130', '135', '140', '250']),
      ...line(30, ['2', '8', 'ADT2', 'ROE', 'Sam', 'USA', '86.10', '42', '90', '95', '100', '120', '125', '130', '230']),
      ...line(40, ['3', '9', 'LEE', 'Ann', 'USA', '85.00', '43', '80', '85', '90', '100', '105', '110', '200']),
    ];
    const rows = parseUsamwRows([page], 'Meet', '2026-03-29').rows.map(({ row }) => row);
    expect(rows.map((r) => [r.name, r.bodyWeight, r.total])).toEqual([
      ['Jason Farrow', 87.5, 250],
      ['Sam Roe', 86.1, 230],
      ['Ann Lee', 85, 200],
    ]);
  });
});

