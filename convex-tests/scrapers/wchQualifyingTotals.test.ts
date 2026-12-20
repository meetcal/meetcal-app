import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Cell, Sheet } from '../../convex/lib/xlsx';
import { workbook } from '../../convex/lib/xlsx';
import { readWorkbook } from '../../convex/scrapers/lib/xlsxRead';
import { championshipsYear, nationalStandardsFiles, parseNationalStandards } from '../../convex/scrapers/parse/wchQualifyingTotals';
import { run } from '../../convex/scrapers/wchQualifyingTotals';
import { replaceQualifyingTotalSet } from '../../convex/ingest';
import { JOBS } from '../../convex/cronJobs';
import { fakeMutationCtx, handlerOf } from '../fakeDb';

const FILE_2026 = 'https://weightliftingcanada.ca/wp-content/uploads/2026/02/2026-National-and-JR-Standards.xlsx';
const FILE_2027 = 'https://weightliftingcanada.ca/wp-content/uploads/2027/02/2027-National-and-JR-Standards.xlsx';

const media = (date: string, title: string, url: string) => ({ date, title: { rendered: title }, source_url: url });

const mockMedia = jest.fn<Promise<unknown>, []>();
const mockFile = jest.fn<Promise<Uint8Array>, [string]>();
jest.mock('../../convex/scrapers/lib/http', () => ({
  ...jest.requireActual('../../convex/scrapers/lib/http'),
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

  it("finds the xlsx files whose title names National and Standards, newest year first", () => {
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
  const fileAs = (year: number) => workbook(withRows((rows) => rows.map((row) => row.map((cell) => (typeof cell === 'string' ? cell.replace(/^2026 /, `${year} `) : cell)))));

  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    mockMedia.mockResolvedValue([media('2026-02-22T17:27:53', '2026 National and JR Standards', FILE_2026)]);
    mockFile.mockResolvedValue(workbook(sheets));
  });
  afterEach(() => jest.restoreAllMocks());

  it('loads nothing once the file\'s championships are over, and says so', async () => {
    at('2026-12-19');
    const { runMutation } = deployment();
    expect(await start({ runMutation }, {})).toEqual({ year: 2027, fileUrl: null, sets: [], written: [] });
    expect(runMutation).not.toHaveBeenCalled();
    expect(mockFile).not.toHaveBeenCalled();
    expect(console.log).toHaveBeenCalledWith('wch-qualifying-totals: no 2027 national standards file in the media library, nothing loaded');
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
    mockFile.mockResolvedValue(fileAs(2027));
    const dry = await handlerOf<{ dryRun: boolean }, { sets: unknown[]; written: unknown[] }>(run)({ runMutation }, { dryRun: true });
    expect([dry.sets.length, dry.written]).toEqual([2, []]);
    expect(runMutation).not.toHaveBeenCalled();
  });
});
