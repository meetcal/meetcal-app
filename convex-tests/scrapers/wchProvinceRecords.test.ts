import { NOVA_SCOTIA_SHEET } from '../../convex/lib/wch';
import { isMaintainedWso, RECORD_PROVINCES } from '../../convex/lib/wsoSources';
import { PROVINCE_SOURCES, run } from '../../convex/scrapers/wchProvinceRecords';
import { parseMbRecords, parseOnRecords, parseQcRecords } from '../../convex/scrapers/parse/provinces/pdfs';
import { parseQcMasters, parseSkRecords } from '../../convex/scrapers/parse/provinces/sheets';
import { mbRecordLinks, nsRecordsCsv, onRecordLink, qcRecordLinks, skRecordLinks } from '../../convex/scrapers/parse/provinces/sources';
import { parseBcRecords, parseNsRecords } from '../../convex/scrapers/parse/provinces/tables';
import { handlerOf } from '../support/fakeDb';

const line = (...cells: string[]) => ({ text: cells.join(' '), runs: cells.map((text, x) => ({ text, x, end: x + 1 })) });
const link = (title: string, href: string) => `<a href="${href}">${title}</a>`;
const file = 'a'.repeat(43);
const nsCsvUrl = `https://docs.google.com/spreadsheets/d/${NOVA_SCOTIA_SHEET}/gviz/tq?tqx=out:csv&sheet=Records`;
const imunifyChallenge = '<!DOCTYPE html><html lang="en"><head><link rel="icon" href="data:,">\n  <title>One moment, please...</title></head><body></body></html>';
const ns = [
  'AgeGroup,M/F,ageLow,ageUpper,bwUpper,Lift,Record,Name,Nation,Date,Place,Event',
  ...['M', 'F'].flatMap((gender) => ['SENIOR', 'YOUTH', gender + '30'].map((age) => `${age},${gender},,,77,Snatch,84,STANDARD,,,,`)),
  'SENIOR,F,,,77,Clean & Jerk,109.5,"RAY, Lou",CAN,2026-03-14,Halifax,"Open, Round 1"',
].join('\n');

describe('current provincial record publications', () => {
  it('reads the live indexes and excludes historical links and cross-site lookalikes', () => {
    const html =
      link('Ontario Weightlifting Records Archives', '/old.pdf') +
      link('Ontario Weightlifting Records', 'https://example.com/other.pdf') +
      '<a aria-label="Ontario Weightlifting Records 2026" href="/new.pdf"></a>';
    expect(onRecordLink(html)).toBe('https://www.onweightlifting.ca/new.pdf');
    expect(() => onRecordLink(html + link('Ontario Weightlifting Records', '/another.pdf'))).toThrow('found 2');
    const qc =
      link('Records Hommes Provinciaux anciennes catégories', 'archive.pdf') +
      link('Records Hommes Provinciaux - Nouvelles catégories', 'H.pdf') +
      link('Records Femmes Provinciaux - Nouvelles catégories', '/F.pdf') +
      link('Records Maîtres Hommes/Femmes', 'M.xlsx');
    expect(qcRecordLinks(qc)).toEqual({ men: 'https://fedhaltero.qc.ca/H.pdf', women: 'https://fedhaltero.qc.ca/F.pdf', masters: 'https://fedhaltero.qc.ca/M.xlsx' });
    const sk = ['Male', 'Female', 'Masters'].map((label, i) => link(`SWA ${label} Records`, `https://docs.google.com/spreadsheets/d/${file}${i}/edit`)).join('');
    expect(skRecordLinks(sk).masters).toBe(`https://docs.google.com/spreadsheets/d/${file}2/export?format=xlsx`);
    const mb = ['Men', 'Women'].map((label, i) => link(`MWA Senior Provincial Records – ${label}`, `https://drive.google.com/file/d/${file}${i}/view`)).join('');
    expect(mbRecordLinks(mb, link('MWA (8 BW categories) Masters Records', '/masters.pdf'))).toMatchObject({
      women: `https://drive.google.com/uc?export=download&id=${file}1`,
      masters: 'https://mbweightlifting.wordpress.com/masters.pdf',
    });
    expect(nsRecordsCsv(`const SHEET = '${NOVA_SCOTIA_SHEET}'`)).toBe(nsCsvUrl);
    expect(() => nsRecordsCsv('')).toThrow('missing Nova Scotia');
    expect(() => nsRecordsCsv(`const SHEET = '${file}'`)).toThrow(`moved to sheet ${file}`);
  });

  it.each([
    ['the records page', `const SHEET = '${NOVA_SCOTIA_SHEET}'`, []],
    ['a bot challenge, and logs it', imunifyChallenge, [[expect.stringContaining('Imunify360 bot challenge')]]],
  ])('reads the Nova Scotia sheet when the site answers with %s', async (_answer, html, warnings) => {
    const runJob = handlerOf<{ only: string[]; dryRun?: boolean }, unknown>(run);
    const runMutation = jest.fn();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const fetch = jest.spyOn(global, 'fetch').mockResolvedValueOnce(new Response(html)).mockResolvedValueOnce(new Response(ns));
    try {
      await expect(runJob({ runMutation }, { only: ['Nova Scotia'], dryRun: true })).resolves.toMatchObject([
        { wso: 'Nova Scotia', records: expect.arrayContaining([expect.objectContaining({ cjRecord: 109.5 })]) },
      ]);
      expect(fetch).toHaveBeenLastCalledWith(nsCsvUrl, expect.anything());
      expect(warn.mock.calls).toEqual(warnings);
      expect(runMutation).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
      fetch.mockRestore();
    }
  });

  it('preserves the province registry through cleanup and refuses unknown or partial selection before running', async () => {
    expect(PROVINCE_SOURCES.map(({ wso }) => wso).sort()).toEqual(Object.values(RECORD_PROVINCES).sort());
    expect(PROVINCE_SOURCES.every(({ wso }) => isMaintainedWso(wso))).toBe(true);
    const runJob = handlerOf<{ only: string[]; dryRun?: boolean }, unknown>(run);
    const runMutation = jest.fn();
    await expect(runJob({ runMutation }, { only: ['Ontario', 'Florida'] })).rejects.toThrow('supported Canadian province');
    expect(runMutation).not.toHaveBeenCalled();
  });

  it('reads quoted Nova Scotia CSV, names, fractional marks, thresholds and missing data without conflating them', () => {
    const rows = parseNsRecords(ns);
    expect(rows).toHaveLength(6);
    expect(rows).toContainEqual(
      expect.objectContaining({
        wso: 'Nova Scotia',
        gender: 'Women',
        ageCategory: 'Senior',
        weightClass: '77',
        snatchRecord: 84,
        snatchBy: { name: 'Standard' },
        cjRecord: 109.5,
        cjBy: { name: 'Lou RAY', date: '2026-03-14', location: 'Open, Round 1, Halifax' },
        totalRecord: null,
      }),
    );
    expect(() => parseNsRecords(ns.replace('F30', 'F35'))).toThrow('missing Women Masters 30');
    expect(() => parseNsRecords(ns.replace('84,STANDARD', 'oops,STANDARD'))).toThrow('invalid mark');
    expect(() => parseNsRecords(ns + '\nSENIOR,M,,,77,Snatch,90,STANDARD,,,,')).toThrow('duplicate');
  });

  it('splits British Columbia panels by gender and Masters band, including the combined 85 and 90 panel', () => {
    const table = (band = '') => `<table><tr><th>Weight Class</th><th>Name</th><th>Club</th><th>Record</th><th>Date</th></tr>
      ${band}<tr><td>+86 kg</td></tr><tr><td>Snatch</td><td>Jo Snow</td><td>A</td><td>92,5</td><td>2026-02-13</td></tr></table>`;
    const panel = (id: string, content: string) => `<div class="tabs-panel" id="${id}">${content}</div>`;
    const regular = ['womens', 'mens'].flatMap((g) => ['youth', 'junior', 'senior'].map((age) => panel(`${g}-${age}`, table()))).join('');
    const masters = Array.from({ length: 11 }, (_, i) => 35 + i * 5)
      .map((age) =>
        panel(
          age === 85 ? 'age85' : `age${age}${age + 4}`,
          ["Women's", "Men's"]
            .map((sex) => `<h3>${sex} Records</h3>` + table(age === 85 ? '<tr><td>85-89 Age Group:</td></tr><tr><td>90+ Age Group:</td></tr>' : ''))
            .join(''),
        ),
      )
      .join('');
    expect(parseBcRecords(regular + masters)).toContainEqual(
      expect.objectContaining({ ageCategory: 'Masters 90', gender: 'Women', weightClass: '86+', snatchRecord: 92.5, snatchBy: { name: 'Jo Snow', date: '2026-02-13' } }),
    );
    expect(() => parseBcRecords(masters)).toThrow('Women Senior');
  });

  it('uses the Ontario row code, ignores unclaimed 1900 zeroes and joins separate name columns', () => {
    const rows = ['W', 'M'].flatMap((sex) =>
      ['JUVI', 'YOUTH', 'JUNIOR', 'SENIOR', '30'].map((age) => line(sex + age, '77+ kg', 'Snatch', 'Van Lee', 'FLO', '1999', 'Club', '91', '2026-02-02', 'Toronto')),
    );
    const result = parseOnRecords([rows, [line('WJUVI', '77+ kg', 'Total', '0', '0', '0', '1900-01-01')]]);
    expect(result).toHaveLength(10);
    expect(result).toContainEqual(
      expect.objectContaining({
        gender: 'Women',
        ageCategory: 'U15',
        weightClass: '77+',
        snatchBy: { name: 'FLO Van Lee', date: '2026-02-02', location: 'Toronto' },
        snatchRecord: 91,
        totalRecord: null,
      }),
    );
    expect(() => parseOnRecords([rows, [line('W30', '61 kg', 'Total', '0', '0', '123', '2026-02-02')]])).toThrow('missing Ontario record holder');
  });

  it('keeps Québec French lift names, month-only dates and open Masters marks distinct', () => {
    const pages = ['JUNIORS', 'SÉNIORS'].map((group) => [
      line(`RECORDS DU QUÉBEC – FEMMES ${group}`),
      line('86 kg + Arraché 112 kg Ana Roy ABC 23-10-2022'),
      line('Épaulé-jeté 140 kg Lee Smith XYZ 23-10-2022'),
      line('Total 252 kg Lee Smith XYZ 11-2007'),
    ]);
    expect(parseQcRecords(pages, 'Women')[1]).toMatchObject({
      weightClass: '86+',
      ageCategory: 'Senior',
      snatchBy: { name: 'Ana Roy', date: '2022-10-23' },
      cjRecord: 140,
      totalRecord: 252,
      totalBy: { name: 'Lee Smith' },
    });
    expect(parseQcRecords(pages, 'Women')[1]?.totalBy).not.toHaveProperty('date');
    expect(() => parseQcRecords(pages, 'Men')).toThrow('wrong Québec');
    const rows = [
      ['QCM', 'Québec', 'M30', 'Hommes', '110', 'ARRACHÉ', 72, 'SMITH Jo', 'AAA', '2026-01-28', 'Laval', 'Classic'],
      ['QCM', 'Québec', 'W35', 'Femmes', '77', 'TOTAL', 175, ''],
    ];
    expect(parseQcMasters([{ name: 'Records', rows }])).toMatchObject([
      { ageCategory: 'Masters 30', snatchBy: { name: 'Jo SMITH', location: 'Classic, Laval' } },
      { ageCategory: 'Masters 35', totalBy: { name: 'Standard' } },
    ]);
    expect(() => parseQcMasters([{ name: 'Archive', rows }])).toThrow('missing Québec');
  });

  it('keeps the day of a timed Québec record and omits a year with no month or day', () => {
    const rows = [
      ['QCM', 'Québec', 'M30', 'Hommes', '110', 'ARRACHÉ', 72, 'SMITH Jo', 'AAA', 46000.875],
      ['QCM', 'Québec', 'W35', 'Femmes', '77', 'TOTAL', 175, 'LEE Kim', 'AAA', 2025],
    ];
    const [timed, yearOnly] = parseQcMasters([{ name: 'Records', rows }]);
    expect(timed?.snatchBy).toMatchObject({ name: 'Jo SMITH', date: '2025-12-09' });
    expect(yearOnly?.totalBy).toEqual({ name: 'Kim LEE' });
  });

  it('reads Manitoba classes across page breaks, taking the class from the middle lift', () => {
    const group = [
      line('Snatch Pat Lee 62 Senior Club 26-Sept-2026'),
      line('77 Clean & Jerk Pat Lee 77 Senior Club 26-Sept-2026'),
      line('Total Pat Lee 139 Senior Club 26-Sept-2026'),
    ];
    expect(parseMbRecords([group.slice(0, 1), group.slice(1)], 'Women')[0]).toMatchObject({
      gender: 'Women',
      weightClass: '77',
      snatchBy: { name: 'Pat Lee', date: '2026-09-26' },
      totalRecord: 139,
    });
    const masters = ['Male', 'Female'].flatMap((g) => [
      line('Masters30-34'),
      line(g + ' Weight Class'),
      line('Snatch Lee Ray 66 Can Mast 2025'),
      line('86+ Clean & Jerk Lee Ray 85 May 18/25 (panam)'),
      line('Total'),
    ]);
    expect(parseMbRecords([masters], 'Masters')[1]).toMatchObject({
      ageCategory: 'Masters 30',
      weightClass: '86+',
      snatchBy: { name: 'Lee Ray', location: 'Can Mast 2025' },
      cjBy: { name: 'Lee Ray', date: '2025-05-18' },
      totalRecord: null,
    });
    expect(() => parseMbRecords([group.slice(0, 2)], 'Women')).toThrow('incomplete Manitoba');
  });

  it('selects the named Saskatchewan tabs and carries the weight and Masters band to subsequent lifts', () => {
    const sheets = ['Senior', 'Junior', 'Youth'].map((name) => ({
      name,
      rows: [
        ['Weight Class', 'The Lifts', 'Surname', 'Given Name', "Record (Kg's)", 'Date'],
        ['>110', 'Snatch', 'Lu', 'SAM', 91, '26-Apr-2025'],
        ['', 'Clean & Jerk', 'Minimum', 'Threshold', 114, ''],
      ],
    }));
    expect(parseSkRecords([...sheets, { name: '2018', rows: [] }], 'Men')[0]).toMatchObject({
      weightClass: '110+',
      snatchBy: { name: 'SAM Lu', date: '2025-04-26' },
      cjBy: { name: 'Standard' },
    });
    expect(() => parseSkRecords(sheets.slice(0, 2), 'Men')).toThrow('missing Youth');
    const masters = ["Men's", 'Ladies'].map((name) => ({
      name,
      rows: [
        ['Weight Class', 'Category', 'The Lifts', 'Surname', 'Given Name', 'YOB', "Record (Kg's)", 'Date'],
        ['77', '35-39', 'Total', 'Entry', 'Level', '', 111, ''],
      ],
    }));
    expect(parseSkRecords(masters, 'Masters')[1]).toMatchObject({ gender: 'Women', ageCategory: 'Masters 35', totalBy: { name: 'Standard' } });
  });
});
