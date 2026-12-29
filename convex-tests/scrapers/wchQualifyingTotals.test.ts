import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Cell, Sheet } from '../../convex/lib/xlsx';
import { workbook } from '../../convex/lib/xlsx';
import { IWF_SENIOR_CLASSES_2026 } from '../../convex/lib/weightClass';
import { readWorkbook } from '../../convex/scrapers/lib/xlsxRead';
import { championshipsYear, nationalStandardsFiles, parseNationalStandards } from '../../convex/scrapers/parse/wchQualifyingTotals';
import { parseMastersTotals, mastersChampionshipUrl, mastersTotalsUrl } from '../../convex/scrapers/parse/wchMastersTotals';
import { WCH_2027_MARKERS } from '../../convex/scrapers/parse/wchStandards';
import { run, masters } from '../../convex/scrapers/wchQualifyingTotals';
import { replaceQualifyingTotalSet } from '../../convex/ingest';
import { JOBS } from '../../convex/cronJobs';
import { fakeMutationCtx, handlerOf } from '../support/fakeDb';

const FILE_2026 = 'https://weightliftingcanada.ca/wp-content/uploads/2026/02/2026-National-and-JR-Standards.xlsx';
const FILE_2027 = 'https://weightliftingcanada.ca/wp-content/uploads/2027/02/2027-National-and-JR-Standards.xlsx';

const media = (date: string, title: string, url: string) => ({ date, title: { rendered: title }, source_url: url });

const mockMedia = jest.fn<Promise<unknown>, []>();
const mockText = jest.fn<Promise<string>, [string]>();
const mockPdf = jest.fn<Promise<string[][]>, []>();
const markers = (gender: string) => JSON.parse(readFileSync(join(__dirname, `fixtures/wch-markers-${gender}-2026-20261219.json`), 'utf8'));
const mockMarkers = jest.fn((bytes: Uint8Array) => markers(new TextDecoder().decode(bytes).includes('Women') ? 'women' : 'men'));
jest.mock('../../convex/scrapers/lib/pdf', () => ({ pdfLines: async () => mockPdf(), pdfRunLines: async (bytes: Uint8Array) => mockMarkers(bytes) }));
const mockFile = jest.fn<Promise<Uint8Array>, [string]>();
jest.mock('../../convex/scrapers/lib/http', () => ({
  ...jest.requireActual('../../convex/scrapers/lib/http'),
  fetchText: (url: string) => mockText(url),
  fetchPdf: async (url: string) => new TextEncoder().encode(url),
  fetchJson: jest.fn(() => mockMedia()),
  fetchBytes: jest.fn((url: string) => mockFile(url)),
}));

const sheets: Sheet[] = JSON.parse(readFileSync(join(__dirname, 'fixtures/wch-national-standards-2026-20261219.json'), 'utf8'));
const sets = parseNationalStandards(sheets);
const setOf = (eventName: string) => sets.find((set) => set.eventName === eventName);

const withRows = (edit: (rows: readonly (readonly Cell[])[]) => (readonly Cell[])[]): Sheet[] => sheets.map((sheet) => ({ ...sheet, rows: edit(sheet.rows) }));
const relabelled = (from: string, to: string): Sheet[] => withRows((rows) => rows.map((row) => row.map((cell) => (cell === from ? to : cell))));

describe('WCH 2026 national and junior standards', () => {
  it('reads the senior and junior blocks as one set each, women and men, totals as printed', () => {
    expect(sets.map((set) => [set.eventName, set.year, set.ageCategory, set.rows.length])).toEqual([
      ['2026 Canadian Senior Championships', 2026, 'Senior', 16],
      ['2026 Canadian Junior Championships', 2026, 'Junior', 16],
    ]);
    const senior = setOf('2026 Canadian Senior Championships')?.rows ?? [];
    expect(senior.filter((row) => row.gender === 'Women').map((row) => [row.weightClass, row.qualifyingTotal])).toEqual([
      ['48kg', 138],
      ['53kg', 148],
      ['58kg', 158],
      ['63kg', 167],
      ['69kg', 176],
      ['77kg', 186],
      ['86kg', 195],
      ['+86kg', 219],
    ]);
    expect(senior.find((row) => row.gender === 'Men' && row.weightClass === '+110kg')).toEqual({ ageCategory: 'Senior', gender: 'Men', weightClass: '+110kg', qualifyingTotal: 333 });
    const junior = setOf('2026 Canadian Junior Championships')?.rows ?? [];
    expect(junior.find((row) => row.gender === 'Men' && row.weightClass === '60kg')).toEqual({ ageCategory: 'Junior', gender: 'Men', weightClass: '60kg', qualifyingTotal: 138 });
    expect(junior.find((row) => row.gender === 'Women' && row.weightClass === '+86kg')?.qualifyingTotal).toBe(139);
  });

  it('reads the same rows from the xlsx file', () => {
    expect(parseNationalStandards(readWorkbook(workbook(sheets)))).toEqual(sets);
  });

  it('fails loudly when the layout is not the one it reads', () => {
    expect(() => parseNationalStandards(relabelled('2026 Senior National Standards', '2026 Senior Standards').map((sheet) => ({ ...sheet, rows: sheet.rows.slice(0, 11) })))).toThrow(
      'no "<year> Senior/Junior National Standards" block',
    );
    expect(() => parseNationalStandards(relabelled('2026 Junior National Standards', '2026 Youth National Standards'))).toThrow('unknown level');
    expect(() => parseNationalStandards(withRows((rows) => rows.map((row) => (row[0] === 'Women' ? row.map((cell) => (cell === 'Marker' ? 'Target' : cell)) : [...row]))))).toThrow(
      'no "Women, Marker, <share>" header',
    );
    expect(() => parseNationalStandards(withRows((rows) => rows.map((row) => (row[0] === 58 ? [58, 213, 157.5, '', 71, 328, 243] : [...row]))))).toThrow('unreadable Women row');
    expect(() => parseNationalStandards(withRows((rows) => rows.map((row) => (row[0] === 48 ? [48, 186, 'n/a', '', 60, 293, 217] : [...row]))))).toThrow('unreadable Women row');
    expect(() => parseNationalStandards(relabelled('2026 Junior National Standards', '2026 Senior National Standards'))).toThrow('repeats a block');
  });

  it('finds the xlsx files whose title names National and Standards, newest year first', () => {
    expect(
      nationalStandardsFiles([
        media('2026-02-22T17:27:53', '2026 National and JR Standards', FILE_2026),
        media('2027-02-01T00:00:00', '2027 National and JR Standards', FILE_2027),
        media('2027-03-01T00:00:00', '2027 Selection Standards', 'https://cdn.test/2027-Selection-Standards.xlsx'),
        media('2027-03-01T00:00:00', '2027 National Standards', 'https://cdn.test/2027-National-Standards.pdf'),
        media('2027-03-01T00:00:00', 'National Standards', 'https://cdn.test/National-Standards.xlsx'),
        { source_url: 'https://cdn.test/no-title.xlsx' },
      ]).map((file) => [file.year, file.url]),
    ).toEqual([
      [2027, FILE_2027],
      [2026, FILE_2026],
    ]);
    expect(nationalStandardsFiles([])).toEqual([]);
    expect(() => nationalStandardsFiles({ code: 'rest_no_route' })).toThrow('not a list');
  });

  it("takes the next championships as this year's until July 1 and next year's from then", () => {
    expect(championshipsYear('2026-06-30')).toBe(2026);
    expect(championshipsYear('2026-07-01')).toBe(2027);
    expect(championshipsYear('2026-12-19')).toBe(2027);
    expect(championshipsYear('2027-01-01')).toBe(2027);
  });

  it('runs nightly after the WCH standards', () => {
    expect(JOBS['wch-qualifying-totals']?.schedule).toBe('35 7 * * *');
  });
});

describe('wch-qualifying-totals run', () => {
  const replace = handlerOf<{ eventName: string; federation?: string; rows: Record<string, unknown>[] }, Record<string, number>>(replaceQualifyingTotalSet);
  const start = handlerOf<Record<string, never>, { year: number; fileUrl: string | null; written: Record<string, unknown>[] }>(run);
  const deployment = () => {
    const { ctx, rows } = fakeMutationCtx();
    const runMutation = jest.fn((_ref: unknown, args: { eventName: string; federation?: string; rows: Record<string, unknown>[] }) => replace(ctx, args));
    return { runMutation, rows };
  };
  const at = (date: string) => jest.spyOn(Date, 'now').mockReturnValue(Date.parse(`${date}T17:00:00Z`));
  const fileAs = (year: number, useCurrentClasses = true) =>
    workbook(
      withRows((rows) => {
        let index = 0;
        return rows.map((row) => {
          if (row[0] === 'Women') index = 0;
          const revised = row.map((cell) => (typeof cell === 'string' ? cell.replace(/^2026 /, `${year} `) : cell));
          if (useCurrentClasses && typeof row[2] === 'number' && typeof row[1] === 'number') {
            revised[0] = IWF_SENIOR_CLASSES_2026.Women[index] ?? '';
            revised[4] = IWF_SENIOR_CLASSES_2026.Men[index] ?? '';
            index++;
          }
          return revised;
        });
      }),
    );

  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    mockMedia.mockResolvedValue([media('2026-02-22T17:27:53', '2026 National and JR Standards', FILE_2026)]);
    mockFile.mockResolvedValue(workbook(sheets));
  });
  afterEach(() => jest.restoreAllMocks());

  it("loads nothing once the file's championships are over, and says so", async () => {
    at('2027-12-19');
    const { runMutation } = deployment();
    expect(await start({ runMutation }, {})).toEqual({ year: 2028, fileUrl: null, sets: [], written: [] });
    expect(runMutation).not.toHaveBeenCalled();
    expect(mockFile).not.toHaveBeenCalled();
    expect(console.log).toHaveBeenCalledWith('wch-qualifying-totals: no 2028 national standards file in the media library, nothing loaded');
  });

  it('seeds only the confirmed cycle from JR Nat and SR Nat, without youth-only classes or replacing a later workbook', async () => {
    at('2026-12-20');
    const { runMutation, rows } = deployment();
    expect(await start({ runMutation }, {})).toMatchObject({ year: 2027, markerUrls: WCH_2027_MARKERS });
    expect(rows('qualifying_totals')).toHaveLength(32);
    expect(rows('qualifying_totals')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ eventName: '2027 Canadian Junior Championships', weightClass: '60kg', qualifyingTotal: 137 }),
        expect.objectContaining({ eventName: '2027 Canadian Senior Championships', weightClass: '49kg', qualifyingTotal: 143 }),
      ]),
    );
    mockMedia.mockResolvedValue([media('2027-02-01', '2027 National and JR Standards', FILE_2027)]);
    mockFile.mockResolvedValue(fileAs(2027));
    await start({ runMutation }, {});
    mockMedia.mockResolvedValue([]);
    await start({ runMutation }, {});
    expect(rows('qualifying_totals')).toEqual(expect.arrayContaining([expect.objectContaining({ ageCategory: 'Junior', weightClass: '60kg', qualifyingTotal: 138 })]));
  });

  it("loads the current cycle's file as WCH sets, and a reload of the same file changes nothing", async () => {
    at('2026-05-01');
    const { runMutation, rows } = deployment();
    const first = await start({ runMutation }, {});
    expect(first.fileUrl).toBe(FILE_2026);
    expect(first.written).toEqual([
      { eventName: '2026 Canadian Senior Championships', inserted: 16, updated: 0, deleted: 0, unchanged: 0 },
      { eventName: '2026 Canadian Junior Championships', inserted: 16, updated: 0, deleted: 0, unchanged: 0 },
    ]);
    expect(rows('qualifying_totals')).toHaveLength(32);
    expect(rows('qualifying_totals')[0]).toEqual({ eventName: '2026 Canadian Senior Championships', federation: 'WCH', ageCategory: 'Senior', gender: 'Women', weightClass: '48kg', qualifyingTotal: 138 });
    const again = await start({ runMutation }, {});
    expect(again.written).toEqual([
      { eventName: '2026 Canadian Senior Championships', inserted: 0, updated: 0, deleted: 0, unchanged: 16 },
      { eventName: '2026 Canadian Junior Championships', inserted: 0, updated: 0, deleted: 0, unchanged: 16 },
    ]);
  });

  it("picks the current cycle's file when the library holds several years", async () => {
    at('2026-12-19');
    mockMedia.mockResolvedValue([media('2026-02-22T17:27:53', '2026 National and JR Standards', FILE_2026), media('2027-02-01T00:00:00', '2027 National and JR Standards', FILE_2027)]);
    mockFile.mockImplementation(async (url) => (url === FILE_2027 ? fileAs(2027) : workbook(sheets)));
    const { runMutation } = deployment();
    const result = await start({ runMutation }, {});
    expect(result.fileUrl).toBe(FILE_2027);
    expect(result.written.map((w) => w.eventName)).toEqual(['2027 Canadian Senior Championships', '2027 Canadian Junior Championships']);
  });

  it('writes nothing from a file whose blocks name another year, or on a dry run', async () => {
    at('2026-12-19');
    mockMedia.mockResolvedValue([media('2027-02-01T00:00:00', '2027 National and JR Standards', FILE_2027)]);
    const { runMutation } = deployment();
    await expect(start({ runMutation }, {})).rejects.toThrow('is named for 2027 but holds 2026 Canadian Senior Championships, 2026 Canadian Junior Championships');
    mockFile.mockResolvedValue(fileAs(2027, false));
    await expect(start({ runMutation }, {})).rejects.toThrow('incorrect Women classes');
    expect(runMutation).not.toHaveBeenCalled();
    mockFile.mockResolvedValue(fileAs(2027));
    const dry = await handlerOf<{ dryRun: boolean }, { sets: unknown[]; written: unknown[] }>(run)({ runMutation }, { dryRun: true });
    expect([dry.sets.length, dry.written]).toEqual([2, []]);
    expect(runMutation).not.toHaveBeenCalled();
  });
});

const mastersPages: string[][] = JSON.parse(readFileSync(join(__dirname, 'fixtures/wch-masters-totals-2027.json'), 'utf8'));
const home = readFileSync(join(__dirname, 'fixtures/wchm-home-20261229.html'), 'utf8');
const EVENT_2027 = 'https://www.wchm.ca/2027-canadian-masters-weightlifting-championships/';
const totalsLink = '<a href="/start-list.pdf">Start List</a><a href="/totals-2027.pdf">Qualifying Totals</a>';

describe('WCH Masters qualifying totals', () => {
  it('discovers the event for the cycle on the official site and accepts just its PDF', () => {
    expect(mastersChampionshipUrl(home, 2028)).toBeNull();
    expect(mastersChampionshipUrl(home, 2027)).toBe(EVENT_2027);
    expect(() => mastersChampionshipUrl(home.replace(EVENT_2027, 'https://elsewhere.test/2027/'), 2027)).toThrow('destination');
    expect(mastersTotalsUrl(totalsLink, EVENT_2027)).toBe('https://www.wchm.ca/totals-2027.pdf');
    expect(mastersTotalsUrl(totalsLink, 'https://wchm.ca/2027/')).toBe('https://wchm.ca/totals-2027.pdf');
    expect(() => mastersTotalsUrl(totalsLink.replace('/totals-', 'https://elsewhere.test/totals-'), 'https://wchm.ca/')).toThrow('destination');
    expect(() => mastersTotalsUrl(totalsLink + totalsLink.replace('totals-2027', 'other'), 'https://wchm.ca/')).toThrow('ambiguous');
  });
  it('finds the championships in the list once another event is featured, and waits for a page that is not linked yet', () => {
    const listed = (item: string) => `<section class="ev"><ul><li>${item}</li></ul></section>`;
    const event = '<span class="dt">June 9–11<small>2028</small></span><span class="nm"><strong>Canadian Masters Weightlifting Championships</strong></span>';
    expect(mastersChampionshipUrl(listed(`<a href="/2028/">${event}</a>`), 2028)).toBe('https://wchm.ca/2028/');
    expect(mastersChampionshipUrl(listed(`<div>${event}</div>`), 2028)).toBeNull();
  });
  it('takes the year from the name when the dates lack one, and fails when neither has it', () => {
    const undated = home.replace('June 18–20, 2027', 'June 18–20');
    expect(mastersChampionshipUrl(undated.replace('<h3>Canadian', '<h3>2027 Canadian'), 2027)).toBe(EVENT_2027);
    expect(() => mastersChampionshipUrl(undated, 2027)).toThrow('without a year');
    const nextUndated = '<li><a href="/next/"><span class="dt">TBA</span><span class="nm"><strong>Canadian Masters Weightlifting Championships</strong></span></a></li></ul></section>';
    expect(mastersChampionshipUrl(home.replace('</ul></section>', nextUndated), 2027)).toBe(EVENT_2027);
  });
  it('reads one page linked with and without www as one link', () => {
    const both = totalsLink + totalsLink.replace('/totals-', 'https://wchm.ca/totals-');
    expect(mastersTotalsUrl(both, EVENT_2027)).toBe('https://wchm.ca/totals-2027.pdf');
  });
  it('fails, rather than reporting no totals, when the homepage lists no competitions where it looks', () => {
    expect(() => mastersChampionshipUrl('<a href="/2027/">2027 Canadian Masters Weightlifting Championships</a>', 2027)).toThrow('lists no upcoming competitions');
  });
  it('reads both published grids including the two open classes and M90+ and W90+', () => {
    const set = parseMastersTotals(mastersPages, 2027);
    expect(set.eventName).toBe('2027 Canadian Masters Championships');
    expect(set.rows).toHaveLength(208);
    expect(set.rows).toEqual(
      expect.arrayContaining([
        { gender: 'Men', ageCategory: 'Masters 30', weightClass: '60kg', qualifyingTotal: 150 },
        { gender: 'Women', ageCategory: 'Masters 30', weightClass: '49kg', qualifyingTotal: 87 },
        { gender: 'Men', ageCategory: 'Masters 90', weightClass: '+110kg', qualifyingTotal: 42 },
        { gender: 'Women', ageCategory: 'Masters 90', weightClass: '+86kg', qualifyingTotal: 24 },
      ]),
    );
  });
  it('refuses missing or repeated pages, a stale season, changed headers and truncated rows', () => {
    const men = mastersPages[0] ?? [];
    expect(() => parseMastersTotals([men], 2027)).toThrow('missing page');
    expect(() => parseMastersTotals([men, men], 2027)).toThrow('one 2027 page');
    expect(() => parseMastersTotals(mastersPages, 2028)).toThrow('one 2028 page');
    const altered = (a: string, b: string) => mastersPages.map((page) => page.map((line) => line.replace(a, b)));
    expect(() => parseMastersTotals(altered('M65', 'M60'), 2027)).toThrow('age groups');
    expect(() => parseMastersTotals(altered('142 134', '142'), 2027)).toThrow('incomplete');
    expect(() => parseMastersTotals(altered('142 134', '142 0'), 2027)).toThrow('invalid total');
  });
  it('runs independently, does not write during a dry run, and preserves a same-named event in another federation', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-20T18:00:00Z'));
    try {
      const other = { eventName: '2027 Canadian Masters Championships', gender: 'Women', ageCategory: 'Masters 30', weightClass: '49kg', qualifyingTotal: 91 };
      const { ctx, rows } = fakeMutationCtx({ qualifying_totals: [other] });
      const replace = handlerOf<{ eventName: string; rows: Record<string, unknown>[] }, unknown>(replaceQualifyingTotalSet);
      const runMutation = jest.fn((_ref: unknown, args: { eventName: string; rows: Record<string, unknown>[] }) => replace(ctx, args));
      const load = handlerOf<{ dryRun?: boolean }, unknown>(masters);
      mockText.mockImplementation(async (url) => (url === 'https://wchm.ca/' ? home : totalsLink));
      mockPdf.mockResolvedValue(mastersPages);
      await load({ runMutation }, { dryRun: true });
      expect(runMutation).not.toHaveBeenCalled();
      await expect(load({ runMutation }, {})).resolves.toMatchObject({ written: [{ inserted: 208, deleted: 0 }] });
      await expect(load({ runMutation }, {})).resolves.toMatchObject({ written: [{ unchanged: 208, deleted: 0 }] });
      expect(rows('qualifying_totals')).toHaveLength(209);
      expect(rows('qualifying_totals')).toContainEqual(other);
      expect(JOBS['wch-masters-totals']?.schedule).toBe('40 7 * * *');
    } finally {
      now.mockRestore();
    }
  });
});

it('rejects with the original error when the Masters page, its PDF or the write fails', async () => {
  const now = jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-20T18:00:00Z'));
  try {
    const failed = new Error('fetch failed');
    const runMutation = jest.fn().mockRejectedValue(failed);
    const load = handlerOf<{ dryRun?: boolean }, unknown>(masters);
    mockText.mockRejectedValueOnce(failed);
    await expect(load({ runMutation }, {})).rejects.toBe(failed);
    mockText.mockImplementation(async (url) => (url === 'https://wchm.ca/' ? home : totalsLink));
    mockPdf.mockRejectedValueOnce(failed);
    await expect(load({ runMutation }, {})).rejects.toBe(failed);
    expect(runMutation).not.toHaveBeenCalled();
    mockPdf.mockResolvedValue(mastersPages);
    await expect(load({ runMutation }, {})).rejects.toBe(failed);
    expect(runMutation).toHaveBeenCalledTimes(1);
  } finally {
    now.mockRestore();
  }
});

it('protects the official Canadian set from missing classes or a later marker fallback', async () => {
  const eventName = '2027 Canadian Senior Championships';
  const cls = { ageCategory: 'Senior', gender: 'Men', weightClass: '60kg', qualifyingTotal: 213 };
  const row = { ...cls, eventName, federation: 'WCH' };
  const { ctx, rows } = fakeMutationCtx({ qualifying_totals: [row] });
  const replace = handlerOf(replaceQualifyingTotalSet);
  const args = { eventName, federation: 'WCH', rows: [{ ...cls, qualifyingTotal: 215 }] };
  await expect(replace(ctx, { ...args, onlyIfAbsent: true })).resolves.toMatchObject({ unchanged: 1, updated: 0 });
  await expect(replace(ctx, { ...args, rows: [{ ...cls, weightClass: '65kg' }] })).rejects.toThrow('refusing to remove');
  await expect(replace(ctx, { ...args, onlyIfAbsent: true, rows: [cls, { ...cls, weightClass: '65kg' }] })).rejects.toThrow('incomplete');
  expect(rows('qualifying_totals')).toEqual([row]);

  const invited = fakeMutationCtx({ qualifying_totals: [{ ...row, invitationTotal: 230 }] });
  await expect(replace(invited.ctx, args)).rejects.toThrow('refusing to remove Canadian invitation totals');
});
