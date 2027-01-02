import { describeFailure } from '../../convex/lib/cronAlerts';
import type { WsoResult } from '../../convex/scrapers/lib/regionalRecords';
import { run as runHomeNations } from '../../convex/scrapers/bwlHomeNationRecords';
import { NI_RECORDS, SCOTTISH_RECORDS, WELSH_RECORDS } from '../../convex/scrapers/parse/homeNationSources';
import { PROVINCE_PAGES } from '../../convex/scrapers/parse/provinces/sources';
import { BC_RECORDS_URL, NOVA_SCOTIA_RECORDS, NOVA_SCOTIA_SHEET } from '../../convex/lib/wch';
import { run as runProvinces } from '../../convex/scrapers/wchProvinceRecords';
import { run as runStates, SHEET_CONCURRENCY } from '../../convex/scrapers/wsoRecords';
import { handlerOf } from '../support/fakeDb';

let mockUnreadable: string | null = null;
let mockEmpty: string | null = null;
let mockFiledUnder: string | null = null;

const mockRecords = (wso: string, ...readAs: unknown[]) => {
  const ageCategory = readAs.map((part) => (typeof part === 'string' ? part : JSON.stringify(part))).join(' as ');
  if (mockUnreadable !== null && ageCategory.includes(mockUnreadable)) throw new Error(`unreadable ${ageCategory}`);
  if (mockEmpty !== null && ageCategory.includes(mockEmpty)) return [];
  return [{ wso: mockFiledUnder ?? wso, ageCategory, gender: 'Men', weightClass: '65', snatchRecord: 100, cjRecord: 120, totalRecord: 220 }];
};
const mockNameOf = (bytes: Uint8Array) => new TextDecoder().decode(bytes).split('|')[1];
const mockLines = async (kind: string, bytes: Uint8Array, options: { asDisplayed?: boolean } = {}) => `${kind} ${mockNameOf(bytes)}${options.asDisplayed ? ' displayed' : ''}`;

jest.mock('../../convex/scrapers/lib/pdf', () => ({
  pdfRunLines: (bytes: Uint8Array, options?: object) => mockLines('runs', bytes, options),
  pdfLines: async (bytes: Uint8Array, options?: object) => [[await mockLines('lines', bytes, options)]],
}));
jest.mock('../../convex/scrapers/lib/xlsxRead', () => ({ readWorkbook: (bytes: Uint8Array) => `workbook ${mockNameOf(bytes)}` }));
jest.mock('../../convex/scrapers/lib/wchLegacyWorkbook', () => ({ readLegacyWorkbook: (bytes: Uint8Array) => `legacy ${mockNameOf(bytes)}` }));
jest.mock('../../convex/scrapers/parse/provinces/pdfs', () => ({
  parseOnRecords: (pages: string) => mockRecords('Ontario', pages),
  parseQcRecords: (pages: string, gender: string) => mockRecords('Québec', pages, gender),
  parseMbRecords: (pages: string, group: string) => mockRecords('Manitoba', pages, group),
}));
jest.mock('../../convex/scrapers/parse/provinces/sheets', () => ({
  parseSkRecords: (book: string, group: string) => mockRecords('Saskatchewan', book, group),
  parseQcMasters: (book: string) => mockRecords('Québec', book, 'Masters'),
}));
jest.mock('../../convex/scrapers/parse/provinces/tables', () => ({
  parseBcRecords: (html: string) => mockRecords('British Columbia', html),
  parseNsRecords: (csv: string) => mockRecords('Nova Scotia', csv),
}));
jest.mock('../../convex/scrapers/parse/homeNationRecords', () => ({
  parseScottishRecords: (book: string, gender: string, masters: boolean) => mockRecords('Scotland', book, `${gender}${masters ? ' masters' : ''}`),
  parseWelshRecords: (lines: string[], link: { gender: string }) => mockRecords('Wales', lines.join(), link.gender),
  parseNorthernIrelandRecords: (book: string) => mockRecords('Northern Ireland', book),
}));
jest.mock('../../convex/scrapers/parse/homeNationSources', () => ({
  ...jest.requireActual('../../convex/scrapers/parse/homeNationSources'),
  welshRecordLinks: () => ['W1', 'W2', 'W3'].map((name) => ({ gender: name, ageCategory: 'Senior', url: `https://wales.test/${name}.pdf` })),
}));
jest.mock('../../convex/scrapers/parse/wso/flat', () => ({ ...jest.requireActual('../../convex/scrapers/parse/wso/flat'), parseFlatSheet: (csv: string, wso: string) => mockRecords(wso, csv) }));
jest.mock('../../convex/scrapers/parse/wso/sideBySide', () => ({
  floridaLayout: (age: string) => age,
  carolinaLayout: (age: string) => age,
  parseSideBySide: (csv: string, wso: string, age: string) => mockRecords(wso, csv, age),
}));
jest.mock('../../convex/scrapers/parse/wso/usawTemplate', () => ({ parseUsawTemplate: (csv: string, wso: string) => ({ records: mockRecords(wso, csv), warnings: ['a row was skipped'] }) }));
jest.mock('../../convex/scrapers/parse/wso/mountainSouth', () => ({
  mountainSouthPdfUrls: () => [1, 2, 3, 4, 5].map((n) => `https://mountainsouth.org/${n}.pdf`),
  parseMountainSouth: (lines: string, wso: string) => mockRecords(wso, lines),
}));

const DOC = 'd'.repeat(43);
const link = (label: string, href: string) => `<a href="${href}">${label}</a>`;
const sheetLink = (label: string, id: string) => link(label, `https://docs.google.com/spreadsheets/d/${DOC}${id}/edit`);
const driveLink = (label: string, id: string) => link(label, `https://drive.google.com/file/d/${DOC}${id}/view`);
const workbookAt = (id: string) => `https://docs.google.com/spreadsheets/d/${DOC}${id}/export?format=xlsx`;
const driveAt = (id: string) => `https://drive.google.com/uc?export=download&id=${DOC}${id}`;
const pdf = (name: string) => `%PDF-1.7|${name}`;
const workbook = (name: string) => `PK\u0003\u0004|${name}`;
const scottish = (label: string, file: string) => link(label, `/_files/ugd/${file}?dn=${encodeURIComponent(label)}`);
const scottishFile = (label: string, file: string) => new URL(`/_files/ugd/${file}?dn=${encodeURIComponent(label)}`, SCOTTISH_RECORDS).href;

type Page = string | number | 'hangs';

const provincePages: Record<string, Page> = {
  [BC_RECORDS_URL]: 'BC page',
  [PROVINCE_PAGES.ON]: link('Ontario Weightlifting Records', '/on.pdf'),
  'https://www.onweightlifting.ca/on.pdf': pdf('ON'),
  [NOVA_SCOTIA_RECORDS]: `const SHEET = '${NOVA_SCOTIA_SHEET}'`,
  [`https://docs.google.com/spreadsheets/d/${NOVA_SCOTIA_SHEET}/gviz/tq?tqx=out:csv&sheet=Records`]: 'NS csv',
  [PROVINCE_PAGES.QC]:
    link('Records Hommes Provinciaux - Nouvelles catégories', '/H.pdf') + link('Records Femmes Provinciaux - Nouvelles catégories', '/F.pdf') + link('Records Maîtres Hommes/Femmes', '/M.xlsx'),
  'https://fedhaltero.qc.ca/H.pdf': pdf('QC-H'),
  'https://fedhaltero.qc.ca/F.pdf': pdf('QC-F'),
  'https://fedhaltero.qc.ca/M.xlsx': workbook('QC-M'),
  [PROVINCE_PAGES.MB]: driveLink('MWA Senior Provincial Records – Men', 'M') + driveLink('MWA Senior Provincial Records – Women', 'W'),
  [PROVINCE_PAGES.MB_MASTERS]: link('MWA (8 BW categories) Masters Records', '/masters.pdf'),
  [driveAt('M')]: pdf('MB-M'),
  [driveAt('W')]: pdf('MB-W'),
  'https://mbweightlifting.wordpress.com/masters.pdf': pdf('MB-masters'),
  [PROVINCE_PAGES.SK]: sheetLink('SWA Male Records', 'M') + sheetLink('SWA Female Records', 'F') + sheetLink('SWA Masters Records', 'X'),
  [workbookAt('M')]: workbook('SK-M'),
  [workbookAt('F')]: workbook('SK-F'),
  [workbookAt('X')]: workbook('SK-X'),
};

const nationPages: Record<string, Page> = {
  [SCOTTISH_RECORDS]:
    scottish('Male Masters Records', 'mm.xlsx') + scottish('Female Masters Records', 'fm.xls') + scottish('Male Records', 'm.xlsx') + scottish('Female Records', 'f.xlsx'),
  [scottishFile('Male Masters Records', 'mm.xlsx')]: workbook('mm'),
  [scottishFile('Female Masters Records', 'fm.xls')]: workbook('fm'),
  [scottishFile('Male Records', 'm.xlsx')]: workbook('m'),
  [scottishFile('Female Records', 'f.xlsx')]: workbook('f'),
  [WELSH_RECORDS]: 'Wales page',
  'https://wales.test/W1.pdf': pdf('W1'),
  'https://wales.test/W2.pdf': pdf('W2'),
  'https://wales.test/W3.pdf': pdf('W3'),
  [NI_RECORDS]: JSON.stringify([{ source_url: 'https://niweightlifting.com/wp-content/uploads/2026/08/NI-Records-New-Classes.xlsx', date: '2026-08-01' }]),
  'https://niweightlifting.com/wp-content/uploads/2026/08/NI-Records-New-Classes.xlsx': workbook('NI'),
};

type Asked = { url: string; signal: AbortSignal; timeoutMs: number | undefined };

function web(pages: Record<string, Page>, tabs: Record<string, string> = {}) {
  const asked: Asked[] = [];
  const open = { now: 0, most: 0 };
  let timeoutMs: number | undefined;
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  jest.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => ((timeoutMs = ms), timeout(ms)));
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const signal = init?.signal ?? new AbortController().signal;
    asked.push({ url, signal, timeoutMs });
    open.now += 1;
    open.most = Math.max(open.most, open.now);
    try {
      const gid = /[?&]gid=(\d+)/.exec(url)?.[1];
      const page = pages[url] ?? (url.endsWith('/htmlview') ? Object.entries(tabs).map(([name, id]) => `{name: "${name}", pageUrl: "x", gid: "${id}"`).join() : gid === undefined ? 404 : `gid ${gid}`);
      if (page === 'hangs') await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
      await new Promise((resolve) => setImmediate(resolve));
      return typeof page === 'number' ? new Response('', { status: page }) : new Response(page);
    } finally {
      open.now -= 1;
    }
  });
  return { asked, open };
}

type Job = typeof runProvinces;
const readAll = async (job: Job, only?: string[]) => {
  const results = await handlerOf<{ dryRun: boolean; only?: string[] }, WsoResult[]>(job)({}, { dryRun: true, only });
  return Object.fromEntries(results.map(({ wso, records, error }) => [wso, error ?? records.map(({ ageCategory }) => ageCategory)]));
};
const urlsOf = (asked: readonly Asked[]) => asked.map(({ url }) => url);

beforeEach(() => {
  mockUnreadable = null;
  mockEmpty = null;
  mockFiledUnder = null;
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('the Canadian provinces', () => {
  const everyProvince = {
    'British Columbia': ['BC page'],
    Manitoba: ['runs MB-M displayed as Men', 'runs MB-W displayed as Women', 'runs MB-masters displayed as Masters'],
    'Nova Scotia': ['NS csv'],
    Ontario: ['runs ON displayed'],
    Québec: ['runs QC-H displayed as Men', 'runs QC-F displayed as Women', 'workbook QC-M as Masters'],
    Saskatchewan: ['workbook SK-M as Men', 'workbook SK-F as Women', 'workbook SK-X as Masters'],
  };

  it('reads each linked file as the group it is linked for, a province’s files at the same time', async () => {
    const { asked, open } = web(provincePages);
    expect(await readAll(runProvinces)).toEqual(everyProvince);
    expect(urlsOf(asked).sort()).toEqual(Object.keys(provincePages).sort());
    expect(open.most).toBe(3);
  });

  it('fails only the province whose file cannot be parsed, or is not the kind of file expected', async () => {
    web({ ...provincePages, 'https://fedhaltero.qc.ca/M.xlsx': pdf('QC-M') });
    mockUnreadable = 'runs ON';
    expect(await readAll(runProvinces)).toEqual({ ...everyProvince, Ontario: 'unreadable runs ON displayed', Québec: 'expected a xlsx provincial record file' });
  });
});

describe('the British home nations', () => {
  const everyNation = {
    Scotland: ['workbook mm as Men masters', 'legacy fm as Women masters', 'workbook m as Men', 'workbook f as Women'],
    Wales: ['lines W1 displayed as W1', 'lines W2 displayed as W2', 'lines W3 displayed as W3'],
    'Northern Ireland': ['workbook NI'],
  };

  it('reads each linked file as the group it is linked for, two at a time', async () => {
    const { asked, open } = web(nationPages);
    expect(await readAll(runHomeNations)).toEqual(everyNation);
    expect(urlsOf(asked).sort()).toEqual(Object.keys(nationPages).sort());
    expect(open.most).toBe(2);
  });

  it('fails only the nation whose file cannot be parsed', async () => {
    web(nationPages);
    mockUnreadable = 'workbook NI';
    expect(await readAll(runHomeNations)).toEqual({ ...everyNation, 'Northern Ireland': 'unreadable workbook NI' });
  });

  it('cancels a nation’s other download when one fails, and asks for no more of its files', async () => {
    const { asked } = web({ ...nationPages, 'https://wales.test/W1.pdf': 'hangs', 'https://wales.test/W2.pdf': 404 });
    expect(await readAll(runHomeNations, ['Wales'])).toEqual({ Wales: 'GET https://wales.test/W2.pdf failed with 404' });
    expect(urlsOf(asked)).toEqual([WELSH_RECORDS, 'https://wales.test/W1.pdf', 'https://wales.test/W2.pdf']);
    expect(asked[1]?.signal.aborted).toBe(true);
  });

  it('refuses a record of another region, storing nothing', async () => {
    web(nationPages);
    mockFiledUnder = 'Scotland';
    const runMutation = jest.fn();
    const failure: unknown = await handlerOf<{ only: string[] }, unknown>(runHomeNations)({ runMutation }, { only: ['Wales'] }).catch((error: unknown) => error);
    expect(describeFailure(failure).error).toContain('mixed regions or duplicate Wales record classes');
    expect(runMutation).not.toHaveBeenCalled();
  });
});

describe('the US state sources', () => {
  const FLORIDA = [
    ['490899077', 'U13'], ['1300164988', 'U15'], ['1950298087', 'U17'], ['660284224', 'Junior'], ['662417948', 'Senior'], ['1222085467', 'Masters 35'], ['1267986954', 'Masters 40'], ['411054882', 'Masters 45'],
    ['1758139651', 'Masters 50'], ['1041309770', 'Masters 55'], ['1879007867', 'Masters 60'], ['1005330611', 'Masters 65'], ['1193133330', 'Masters 70'], ['373452428', 'Masters 75'], ['851164639', 'Masters 80'],
    ['1894058438', 'Masters 85'], ['575067900', 'Masters 90'],
  ] as const;
  const floridaTabs = Object.fromEntries(FLORIDA.map(([gid, age]) => [age, gid]));
  const readState = (wso: string) => readAll(runStates as Job, [wso]);

  it('reads every tab of a sheet as its own age group, four at a time and with a minute for each', async () => {
    const { asked, open } = web({}, floridaTabs);
    expect(await readState('Florida')).toEqual({ Florida: FLORIDA.map(([gid, age]) => `gid ${gid} as ${age}`) });
    expect(open.most).toBe(SHEET_CONCURRENCY);
    expect(new Set(asked.map(({ timeoutMs }) => timeoutMs))).toEqual(new Set([60_000]));
  });

  it('fails a sheet naming every tab that gave no records', async () => {
    web({}, floridaTabs);
    mockEmpty = 'Masters 9';
    expect(await readState('Florida')).toEqual({ Florida: 'Florida: parsed 0 records from tab gid 575067900 (layout changed?)' });
  });

  it('cancels a sheet’s other tabs when one fails, and asks for no more of them', async () => {
    const { asked } = web({ ...Object.fromEntries(FLORIDA.map(([gid]) => [tabUrl(gid), 'hangs' as const])), [tabUrl('1300164988')]: 404 }, floridaTabs);
    expect(await readState('Florida')).toEqual({ Florida: `GET ${tabUrl('1300164988')} failed with 404` });
    const [, ...tabs] = asked;
    expect(tabs).toHaveLength(SHEET_CONCURRENCY);
    expect(tabs.map(({ signal }) => signal.aborted)).toEqual([true, false, true, true]);
  });

  it('asks Google for one header row where a sheet needs it said, and for a plain export where the table reader loses cells', async () => {
    const north = web({}, { 'Post-Aug2026': '77' });
    expect(await readState('California North')).toEqual({ 'California North': ['gid 77'] });
    expect(urlsOf(north.asked)[1]).toContain('/gviz/tq?tqx=out:csv&headers=1&gid=77');
    jest.restoreAllMocks();
    jest.spyOn(console, 'log').mockImplementation(() => {});
    const texas = web({}, { Records: '1649080864' });
    expect(await readState('Texas-Oklahoma')).toEqual({ 'Texas-Oklahoma': ['gid 1649080864'] });
    expect(urlsOf(texas.asked)[1]).toContain('/export?format=csv&gid=1649080864');
    expect(console.log).toHaveBeenCalledWith('wso records (Texas-Oklahoma): a row was skipped');
  });

  const mountainPdf = (n: number) => `https://mountainsouth.org/${n}.pdf`;
  const mountainPages: Record<string, Page> = { 'https://mountainsouth.org/records/': 'page', ...Object.fromEntries([1, 2, 3, 4, 5].map((n) => [mountainPdf(n), pdf(String(n))])) };

  it('reads every linked PDF at the same time, with a minute for each', async () => {
    const { asked, open } = web(mountainPages);
    expect(await readState('Mountain South')).toEqual({ 'Mountain South': [1, 2, 3, 4, 5].map((n) => `runs ${n}`) });
    expect(open.most).toBe(5);
    expect(asked.slice(1).map(({ timeoutMs }) => timeoutMs)).toEqual([60_000, 60_000, 60_000, 60_000, 60_000]);
  });

  it('names the PDF that could not be read before one that could not be parsed', async () => {
    web({ ...mountainPages, [mountainPdf(5)]: 404 });
    mockUnreadable = 'runs 1';
    expect(await readState('Mountain South')).toEqual({ 'Mountain South': `GET ${mountainPdf(5)} failed with 404` });
  });
});

function tabUrl(gid: string): string {
  return `https://docs.google.com/spreadsheets/d/16sNrOTnGrGeXE4L5skgCfE5vLTA7ggpaHWfMQNh0DfQ/gviz/tq?tqx=out:csv&gid=${gid}`;
}
