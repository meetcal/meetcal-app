import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { latestStandardsPdf, parseBwlStandards, type BwlStandard } from '../../convex/scrapers/parse/bwlStandards';
import { run } from '../../convex/scrapers/bwlStandards';
import { JOBS } from '../../convex/cronJobs';
import { handlerOf } from '../support/fakeDb';

jest.mock('../../convex/scrapers/lib/http', () => ({
  ...jest.requireActual('../../convex/scrapers/lib/http'),
  fetchJson: jest.fn(async () => [
    { date: '2026-10-19T11:55:28', title: { rendered: '2027-minimum-qualification-standards-090926002920' }, source_url: 'https://cdn.test/2027-minimum-qualification-standards.pdf' },
  ]),
  fetchPdf: jest.fn(async () => new Uint8Array()),
}));
const mockLines = jest.fn<Promise<string[][]>, []>();
jest.mock('../../convex/scrapers/lib/pdf', () => ({ pdfLines: () => mockLines() }));

const pages: string[][] = JSON.parse(readFileSync(join(__dirname, 'fixtures/bwl-minimum-qualification-standards-2027-20261219.json'), 'utf8'));
const standards = parseBwlStandards(pages);
const of = (ageCategory: string, gender: string, weightClass: string) =>
  standards.find((s) => s.ageCategory === ageCategory && s.gender === gender && s.weightClass === weightClass);
const classes = (rows: readonly BwlStandard[], ageCategory: string, gender: string) =>
  rows.filter((s) => s.ageCategory === ageCategory && s.gender === gender).map((s) => s.weightClass);

describe('BWL 2027 international minimum qualification standards', () => {
  it('reads a row per age, gender and class the PDF gives a standard for', () => {
    expect(standards).toHaveLength(128);
    expect(standards.filter((s) => s.gender === 'Women')).toHaveLength(64);
    expect(standards.filter((s) => s.gender === 'Men')).toHaveLength(64);
    expect(new Set(standards.map((s) => s.ageCategory))).toEqual(new Set(['Senior', 'U23', 'U20', 'U19', 'U18', 'U17', 'U16', 'U15']));
  });

  it('tells the women from the men by their classes, the first block women and the second men', () => {
    expect(classes(standards, 'Senior', 'Women')).toEqual(['49kg', '53kg', '57kg', '61kg', '69kg', '77kg', '86kg', '+86kg']);
    expect(classes(standards, 'U15', 'Women')).toEqual(['45kg', '49kg', '53kg', '57kg', '61kg', '69kg', '77kg', '+77kg']);
    expect(classes(standards, 'Senior', 'Men')).toEqual(['60kg', '65kg', '70kg', '75kg', '85kg', '95kg', '110kg', '+110kg']);
    expect(classes(standards, 'U16', 'Men')).toEqual(['56kg', '60kg', '65kg', '70kg', '75kg', '85kg', '95kg', '+95kg']);
  });

  it('gives Senior the World standard as A and the European as B, every other age one standard', () => {
    expect(of('Senior', 'Women', '49kg')).toEqual({ ageCategory: 'Senior', gender: 'Women', weightClass: '49kg', standardA: 167, standardB: 161 });
    expect(of('U23', 'Women', '49kg')).toEqual({ ageCategory: 'U23', gender: 'Women', weightClass: '49kg', standardA: 156 });
    expect(of('U20', 'Men', '+110kg')).toEqual({ ageCategory: 'U20', gender: 'Men', weightClass: '+110kg', standardA: 331 });
    expect(of('U15', 'Men', '60kg')).toEqual({ ageCategory: 'U15', gender: 'Men', weightClass: '60kg', standardA: 190 });
    expect(standards.filter((s) => s.standardB !== undefined).every((s) => s.ageCategory === 'Senior')).toBe(true);
  });

  it("stores no row for a '-' cell", () => {
    expect(of('Senior', 'Women', '45kg')).toBeUndefined();
    expect(of('U18', 'Women', '45kg')).toBeUndefined();
    expect(of('U17', 'Women', '45kg')).toEqual({ ageCategory: 'U17', gender: 'Women', weightClass: '45kg', standardA: 123 });
    expect(of('U17', 'Men', '110kg')).toBeUndefined();
    expect(of('U18', 'Men', '110kg')?.standardA).toBe(299);
  });

  it('fails loudly when the layout is not the one it reads', () => {
    const [page = []] = pages;
    expect(() => parseBwlStandards([page.filter((line) => !/^\d/.test(line) || line.startsWith('2027'))])).toThrow('no class rows');
    expect(() => parseBwlStandards([page.map((line) => line.replace('u19 MQS ', ''))])).toThrow("age columns read");
    expect(() => parseBwlStandards([page.filter((line) => !line.startsWith('World'))])).toThrow('no World Seniors');
    expect(() => parseBwlStandards([page.map((line) => (line.startsWith('49 ') ? `${line} 99` : line))])).toThrow('has 10 cells');
    expect(() => parseBwlStandards([page.map((line) => (line.startsWith('53 ') ? line.replace('53 ', '55 ') : line))])).toThrow("neither the women's nor the men's");
    expect(() => parseBwlStandards([page.filter((line) => !/^(?:56|60|65|70|75|85|95|110)\+? /.test(line))])).toThrow("expected a women's and a men's block");
    expect(() => parseBwlStandards([page.map((line) => (line.startsWith('86+ ') ? '86+ - 232 224 217 209 201 - - -' : line))])).toThrow('no World Seniors one');
  });

  it("picks the PDF naming the highest year, and none when the media library has none", () => {
    const item = (date: string, file: string, title = file) => ({ date, title: { rendered: title }, source_url: `https://cdn.test/${file}.pdf` });
    expect(
      latestStandardsPdf([
        item('2026-10-19T11:55:28', '2026-minimum-qualification-standards-new'),
        item('2026-09-01T00:00:00', '2027-minimum-qualification-standards-090926002920'),
        item('2026-12-01T00:00:00', '2027-para-minimum-qualification-standards'),
        item('2026-08-01T00:00:00', '2027-minimum-qualification-standards-draft'),
        item('2026-12-02T00:00:00', 'minimum-qualification-standards'),
      ]),
    ).toBe('https://cdn.test/2027-minimum-qualification-standards-090926002920.pdf');
    expect(latestStandardsPdf([item('2026-10-19T00:00:00', 'IMG_2027', '2027 Minimum Qualification Standards')])).toBe('https://cdn.test/IMG_2027.pdf');
    expect(latestStandardsPdf([])).toBeNull();
    expect(latestStandardsPdf([{ source_url: 'https://cdn.test/selection-policy-2027.pdf' }])).toBeNull();
    expect(() => latestStandardsPdf({ code: 'rest_no_route' })).toThrow('not a list');
  });

  it('runs nightly after the USAW standards', () => {
    expect(JOBS['bwl-standards']?.schedule).toBe('20 7 * * *');
  });
});

describe('bwl-standards run', () => {
  const mutations = () =>
    jest.fn(async (_ref: unknown, args: Record<string, unknown>) => {
      if ('keep' in args) return { deleted: [] };
      return (args.rows as unknown[]).map(() => ({ wasInsert: true, wasChanged: true }));
    });

  beforeEach(() => jest.spyOn(console, 'log').mockImplementation(() => undefined));
  afterEach(() => jest.restoreAllMocks());

  it('stores the rows as BWL standards and prunes only BWL ones', async () => {
    mockLines.mockResolvedValue(pages);
    const runMutation = mutations();
    const result = await handlerOf<Record<string, never>, { pdfUrl: string; inserted: number }>(run)({ runMutation }, {});
    expect(result).toMatchObject({ pdfUrl: 'https://cdn.test/2027-minimum-qualification-standards.pdf', inserted: 128 });
    const prunes = runMutation.mock.calls.filter(([, args]) => 'keep' in args).map(([, args]) => args);
    expect(prunes.map((args) => [args.federation, args.dryRun])).toEqual([
      ['BWL', true],
      ['BWL', false],
    ]);
    const upsert = runMutation.mock.calls.find(([, args]) => 'rows' in args)?.[1] as { rows: Record<string, unknown>[] };
    expect(upsert.rows).toHaveLength(128);
    expect(upsert.rows[0]).toEqual({ federation: 'BWL', ageCategory: 'U17', gender: 'Women', weightClass: '45kg', standardA: 123 });
  });

  it('writes nothing from a PDF it cannot read', async () => {
    mockLines.mockResolvedValue([['Selection policy']]);
    const runMutation = mutations();
    await expect(handlerOf<Record<string, never>, unknown>(run)({ runMutation }, {})).rejects.toThrow('no class rows');
    expect(runMutation).not.toHaveBeenCalled();
  });
});
