import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PdfLine } from '../../convex/scrapers/lib/pdf';
import { markerPdfUrls, parseWchMarkers, WCH_STANDARDS_PAGE, type WchStandard } from '../../convex/scrapers/parse/wchStandards';
import { run } from '../../convex/scrapers/wchStandards';
import { JOBS } from '../../convex/cronJobs';
import { handlerOf } from '../support/fakeDb';

const MEN_PDF = 'https://weightliftingcanada.ca/wp-content/uploads/2026/04/2026-Markers-Final-Men-v2.pdf';
const WOMEN_PDF = 'https://weightliftingcanada.ca/wp-content/uploads/2026/04/2026-Markers-Final-Women-v2.pdf';

const page = (links: readonly [string, string][]) =>
  `<html><body><div class="resources-page__content"><h2>2026 Markers for International Events</h2>${links.map(([href, text]) => `<p><a href="${href}">${text}</a></p>`).join('')}</div></body></html>`;

const PAGE = page([
  [MEN_PDF, '2026 Men&#8217;s Markers'],
  [WOMEN_PDF, '2026 Women&#8217;s Markers'],
  ['https://weightliftingcanada.ca/wp-content/uploads/2022/09/2026-Marker-Explanation.pdf', '2026 Marker Explanation'],
  ['https://weightliftingcanada.ca/wp-content/uploads/2026/02/WLF-LA28-Qualification-System.pdf', 'Qualification system LA28'],
]);

const mockPage = jest.fn<Promise<string>, []>();
jest.mock('../../convex/scrapers/lib/http', () => ({
  ...jest.requireActual('../../convex/scrapers/lib/http'),
  fetchText: jest.fn(() => mockPage()),
  fetchPdf: jest.fn(async (url: string) => new TextEncoder().encode(url)),
}));
const mockRunLines = jest.fn<Promise<PdfLine[][]>, [Uint8Array]>();
jest.mock('../../convex/scrapers/lib/pdf', () => ({ pdfRunLines: (bytes: Uint8Array) => mockRunLines(bytes) }));

const fixture = (gender: string): PdfLine[][] => JSON.parse(readFileSync(join(__dirname, `fixtures/wch-markers-${gender}-2026-20261219.json`), 'utf8'));
const men = fixture('men');
const women = fixture('women');
const standards = [...parseWchMarkers(men), ...parseWchMarkers(women)];
const of = (ageCategory: string, gender: string, weightClass: string) =>
  standards.find((s) => s.ageCategory === ageCategory && s.gender === gender && s.weightClass === weightClass);
const classes = (rows: readonly WchStandard[], ageCategory: string, gender: string) =>
  rows.filter((s) => s.ageCategory === ageCategory && s.gender === gender).map((s) => s.weightClass);

const editLine = (pages: PdfLine[][], startsWith: string, edit: (line: PdfLine) => PdfLine): PdfLine[][] =>
  pages.map((lines) => {
    const at = lines.findIndex((line) => line.text.startsWith(startsWith));
    return lines.map((line, index) => (index === at ? edit(line) : line));
  });

describe('WCH 2026 international markers', () => {
  it('reads a Senior, Junior and Youth row per class of the new categories table', () => {
    expect(standards).toHaveLength(48);
    expect(new Set(standards.map((s) => s.ageCategory))).toEqual(new Set(['Senior', 'Junior', 'Youth']));
    expect(classes(standards, 'Senior', 'Men')).toEqual(['60kg', '65kg', '70kg', '75kg', '85kg', '95kg', '110kg', '+110kg']);
    expect(classes(standards, 'Junior', 'Men')).toEqual(['60kg', '65kg', '70kg', '75kg', '85kg', '95kg', '110kg', '+110kg']);
    expect(classes(standards, 'Youth', 'Men')).toEqual(['56kg', '60kg', '65kg', '70kg', '75kg', '85kg', '95kg', '+95kg']);
    expect(classes(standards, 'Senior', 'Women')).toEqual(['49kg', '53kg', '57kg', '61kg', '69kg', '77kg', '86kg', '+86kg']);
    expect(classes(standards, 'Youth', 'Women')).toEqual(['44kg', '49kg', '53kg', '57kg', '61kg', '69kg', '77kg', '+77kg']);
  });

  it('takes Senior A from SR Elite and B from Next Gen, Junior from JR Elite and JR 2, Youth from Youth Elite and Youth 2, as printed', () => {
    expect(of('Senior', 'Men', '60kg')).toEqual({ ageCategory: 'Senior', gender: 'Men', weightClass: '60kg', standardA: 256, standardB: 247 });
    expect(of('Junior', 'Men', '60kg')).toEqual({ ageCategory: 'Junior', gender: 'Men', weightClass: '60kg', standardA: 232, standardB: 221 });
    expect(of('Youth', 'Men', '60kg')).toEqual({ ageCategory: 'Youth', gender: 'Men', weightClass: '60kg', standardA: 203, standardB: 195 });
    expect(of('Senior', 'Men', '+110kg')).toEqual({ ageCategory: 'Senior', gender: 'Men', weightClass: '+110kg', standardA: 379, standardB: 366 });
    expect(of('Youth', 'Men', '+95kg')).toEqual({ ageCategory: 'Youth', gender: 'Men', weightClass: '+95kg', standardA: 287, standardB: 275 });
    expect(of('Youth', 'Women', '44kg')).toEqual({ ageCategory: 'Youth', gender: 'Women', weightClass: '44kg', standardA: 124, standardB: 118 });
    expect(of('Junior', 'Women', '+86kg')).toEqual({ ageCategory: 'Junior', gender: 'Women', weightClass: '+86kg', standardA: 226, standardB: 215 });
  });

  it('leaves out the 2025 conversion table and the classes a level has no total for', () => {
    expect(of('Senior', 'Men', '71kg')).toBeUndefined();
    expect(of('Senior', 'Men', '94kg')).toBeUndefined();
    expect(of('Youth', 'Men', '110kg')).toBeUndefined();
    expect(of('Junior', 'Men', '56kg')).toBeUndefined();
    expect(of('Youth', 'Women', '86kg')).toBeUndefined();
  });

  it('fails loudly when the layout is not the one it reads', () => {
    expect(() => parseWchMarkers(men.map((lines) => lines.filter((line) => !line.text.startsWith('System #1'))))).toThrow('no new weight categories table');
    expect(() =>
      parseWchMarkers(editLine(men, 'Men Marker', (line) => ({ ...line, runs: line.runs.map((run) => (run.text === 'Next Gen' ? { ...run, text: 'Next Generation' } : run)) }))),
    ).toThrow("columns read");
    expect(() => parseWchMarkers(men.map((lines) => lines.filter((line) => !/^\d+\+? (?:kg|youth)/.test(line.text))))).toThrow('no class rows');
    expect(() => parseWchMarkers(editLine(men, '60 kg', (line) => ({ ...line, runs: line.runs.filter((run) => run.text !== '247') })))).toThrow('but not both');
    expect(() => parseWchMarkers(editLine(men, '60 kg', (line) => ({ ...line, runs: line.runs.map((run) => (run.text === '247' ? { ...run, x: run.x + 25, end: run.end + 25 } : run)) })))).toThrow(
      'sits under no column',
    );
    expect(() => parseWchMarkers(editLine(men, '60 kg', (line) => ({ ...line, runs: line.runs.map((run) => (run.text === '247' ? { ...run, text: '247*' } : run)) })))).toThrow('is not a total');
    expect(() => parseWchMarkers(editLine(men, '95+ youth', (line) => ({ ...line, runs: [...line.runs, { text: '300', x: 613, end: 630 }] })))).toThrow('has a junior or senior total');
  });

  it("links the newest year's marker PDFs and not the explanation", () => {
    expect(markerPdfUrls(PAGE, WCH_STANDARDS_PAGE)).toEqual([MEN_PDF, WOMEN_PDF]);
    const next = page([
      ['/wp-content/uploads/2027/04/2027-Markers-Men.pdf', '2027 Men&#8217;s Markers'],
      ['/wp-content/uploads/2027/04/2027-Markers-Women.pdf', '2027 Women&#8217;s Markers'],
      [MEN_PDF, '2026 Men&#8217;s Markers'],
    ]);
    expect(markerPdfUrls(next, WCH_STANDARDS_PAGE)).toEqual([
      'https://weightliftingcanada.ca/wp-content/uploads/2027/04/2027-Markers-Men.pdf',
      'https://weightliftingcanada.ca/wp-content/uploads/2027/04/2027-Markers-Women.pdf',
    ]);
    expect(markerPdfUrls(page([]), WCH_STANDARDS_PAGE)).toEqual([]);
  });

  it('runs nightly after the BWL standards', () => {
    expect(JOBS['wch-standards']?.schedule).toBe('30 7 * * *');
  });
});

describe('wch-standards run', () => {
  const mutations = () =>
    jest.fn(async (_ref: unknown, args: Record<string, unknown>) => {
      if ('keep' in args) return { deleted: [] };
      return (args.rows as unknown[]).map(() => ({ wasInsert: true, wasChanged: true }));
    });
  const linesOf = (bytes: Uint8Array) => (new TextDecoder().decode(bytes) === WOMEN_PDF ? women : men);

  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    mockPage.mockResolvedValue(PAGE);
    mockRunLines.mockImplementation(async (bytes) => linesOf(bytes));
  });
  afterEach(() => jest.restoreAllMocks());

  it('stores the rows as WCH standards and prunes only WCH ones', async () => {
    const runMutation = mutations();
    const result = await handlerOf<Record<string, never>, { pdfUrls: string[]; inserted: number }>(run)({ runMutation }, {});
    expect(result).toMatchObject({ pdfUrls: [MEN_PDF, WOMEN_PDF], inserted: 48 });
    const prunes = runMutation.mock.calls.filter(([, args]) => 'keep' in args).map(([, args]) => args);
    expect(prunes.map((args) => [args.federation, args.dryRun])).toEqual([
      ['WCH', true],
      ['WCH', false],
    ]);
    const upsert = runMutation.mock.calls.find(([, args]) => 'rows' in args)?.[1] as { rows: Record<string, unknown>[] };
    expect(upsert.rows).toHaveLength(48);
    expect(upsert.rows[0]).toEqual({ federation: 'WCH', ageCategory: 'Youth', gender: 'Men', weightClass: '56kg', standardA: 194, standardB: 185 });
  });

  it('previews the prune on a dry run and writes nothing', async () => {
    const runMutation = mutations();
    const result = await handlerOf<{ dryRun: boolean }, { inserted: number; deleted: string[]; standards: unknown[] }>(run)({ runMutation }, { dryRun: true });
    expect([result.inserted, result.deleted, result.standards.length]).toEqual([0, [], 48]);
    expect(runMutation.mock.calls.every(([, args]) => 'keep' in args && args.dryRun === true)).toBe(true);
  });

  it('writes nothing unless the page links one PDF for men and one for women', async () => {
    const runMutation = mutations();
    mockPage.mockResolvedValue(page([[MEN_PDF, '2026 Men&#8217;s Markers']]));
    await expect(handlerOf<Record<string, never>, unknown>(run)({ runMutation }, {})).rejects.toThrow('links 1 marker PDFs');
    mockPage.mockResolvedValue(PAGE);
    mockRunLines.mockImplementation(async () => men);
    await expect(handlerOf<Record<string, never>, unknown>(run)({ runMutation }, {})).rejects.toThrow('hold Men tables');
    expect(runMutation).not.toHaveBeenCalled();
  });
});
