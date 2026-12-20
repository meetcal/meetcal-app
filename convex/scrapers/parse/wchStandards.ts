import { yearOf } from './wchDates';
import type { PdfLine, PdfRun } from '../lib/pdf';
import { parseHtml } from '../lib/html';
import { absoluteUrl } from '../lib/http';
import { canadianChampionship, type QualifyingTotalSet } from './wchQualifyingTotals';
import { IWF_SENIOR_CLASSES_2026 } from '../../lib/weightClass';
import { normalizeWeightClass } from './standards';

export const WCH_STANDARDS_PAGE = 'https://weightliftingcanada.ca/resources/qualifying-standards-for-international-events/';

export type WchStandard = { ageCategory: string; gender: string; weightClass: string; standardA: number; standardB: number };

const LEVELS = ['Marker', 'Youth 1', 'Youth 2', 'Youth Elite', 'JR 1', 'JR 2', 'JR Elite', 'SR 1', 'SR 2', 'Next Gen', 'SR Elite', 'JR Nat', 'SR Nat'] as const;

type Level = (typeof LEVELS)[number];

const AGE_LEVELS: readonly { ageCategory: string; standardA: Level; standardB: Level }[] = [
  { ageCategory: 'Senior', standardA: 'SR Elite', standardB: 'Next Gen' },
  { ageCategory: 'Junior', standardA: 'JR Elite', standardB: 'JR 2' },
  { ageCategory: 'Youth', standardA: 'Youth Elite', standardB: 'Youth 2' },
];

const OLDER_LEVELS: readonly Level[] = ['JR 1', 'JR 2', 'JR Elite', 'SR 1', 'SR 2', 'Next Gen', 'SR Elite'];

const MAX_CELL_OFFSET = 20;

export function markerPdfUrls(html: string, pageUrl: string): string[] {
  const links = parseHtml(html)
    .querySelectorAll('a[href]')
    .map((link) => ({ href: link.getAttribute('href') ?? '', text: link.text.trim() }))
    .filter(({ href, text }) => /\.pdf(?:[?#]|$)/i.test(href) && /markers/i.test(`${href} ${text}`) && !/explanation/i.test(`${href} ${text}`))
    .map(({ href, text }) => ({ url: absoluteUrl(href, pageUrl), year: yearOf(`${href} ${text}`) ?? 0 }));
  const newest = Math.max(0, ...links.map((link) => link.year));
  return [...new Set(links.filter((link) => link.year === newest).map((link) => link.url))];
}

type Column = { level: Level; center: number };

const center = (run: PdfRun) => (run.x + run.end) / 2;

function headerOf(line: PdfLine): { gender: 'Men' | 'Women'; columns: Column[] } | null {
  const [first, ...rest] = line.runs;
  if (first?.text.trim() !== 'Men' && first?.text.trim() !== 'Women') return null;
  const labels = rest.map((run) => run.text.trim());
  if (labels[0] !== 'Marker') return null;
  if (labels.join('|') !== LEVELS.join('|')) {
    throw new Error(`wch-standards: the ${first.text.trim()} table's columns read ${JSON.stringify(labels)}, not ${LEVELS.join(', ')} (layout changed?)`);
  }
  return { gender: first.text.trim() === 'Men' ? 'Men' : 'Women', columns: rest.map((run, index) => ({ level: LEVELS[index] ?? 'Marker', center: center(run) })) };
}

const CLASS_LABEL = /^(\d+)\s*(\+)?\s*(?:kg)?\s*(youth)?$/i;
const PERCENTAGES = /^(?:\d+%\s*)+$/;

type MarkerRow = { weightClass: string; youthOnly: boolean; cells: Map<Level, number> };

function columnAt(run: PdfRun, columns: readonly Column[], line: string): Level {
  const nearest = columns.reduce((best, column) => (Math.abs(column.center - center(run)) < Math.abs(best.center - center(run)) ? column : best));
  if (Math.abs(nearest.center - center(run)) > MAX_CELL_OFFSET) throw new Error(`wch-standards: ${run.text} in ${JSON.stringify(line)} sits under no column`);
  return nearest.level;
}

function markerRow(line: PdfLine, columns: readonly Column[]): MarkerRow | null {
  const [label, ...cells] = line.runs;
  const match = CLASS_LABEL.exec(label?.text.trim() ?? '');
  if (!match || cells.length === 0) return null;
  const weightClass = normalizeWeightClass(`${match[1]}${match[2] ?? ''}`);
  if (weightClass === null) throw new Error(`wch-standards: unreadable class ${JSON.stringify(label?.text)}`);
  const values = new Map<Level, number>();
  for (const cell of cells) {
    const text = cell.text.trim();
    if (!/^\d+$/.test(text)) throw new Error(`wch-standards: ${JSON.stringify(text)} in ${JSON.stringify(line.text)} is not a total`);
    const level = columnAt(cell, columns, line.text);
    if (values.has(level)) throw new Error(`wch-standards: ${JSON.stringify(line.text)} has two totals under ${level}`);
    values.set(level, Number(text));
  }
  return { weightClass, youthOnly: match[3] !== undefined, cells: values };
}

function standardsOf(row: MarkerRow, gender: string): WchStandard[] {
  if (row.youthOnly && OLDER_LEVELS.some((level) => row.cells.has(level))) {
    throw new Error(`wch-standards: the youth class ${gender} ${row.weightClass} has a junior or senior total`);
  }
  return AGE_LEVELS.flatMap(({ ageCategory, standardA, standardB }) => {
    const a = row.cells.get(standardA);
    const b = row.cells.get(standardB);
    if (a === undefined && b === undefined) return [];
    if (a === undefined || b === undefined) throw new Error(`wch-standards: ${gender} ${row.weightClass} has ${standardA} or ${standardB} but not both`);
    return [{ ageCategory, gender, weightClass: row.weightClass, standardA: a, standardB: b }];
  });
}

function markerTable(pages: readonly (readonly PdfLine[])[]) {
  const lines = pages.flat();
  const start = lines.findIndex((line) => /new weight categories/i.test(line.text));
  if (start < 0) throw new Error('wch-standards: the PDF has no new weight categories table (layout changed?)');
  const headerAt = lines.findIndex((line, index) => index > start && headerOf(line) !== null);
  const header = headerAt < 0 ? null : headerOf(lines[headerAt] ?? { text: '', runs: [] });
  if (header === null) throw new Error('wch-standards: the new weight categories table has no Men or Women column header (layout changed?)');
  const rows: MarkerRow[] = [];
  for (const line of lines.slice(headerAt + 1)) {
    if (PERCENTAGES.test(line.text)) continue;
    const row = markerRow(line, header.columns);
    if (row === null) break;
    rows.push(row);
  }
  if (rows.length === 0) throw new Error(`wch-standards: the ${header.gender} new weight categories table has no class rows`);
  return { gender: header.gender, rows };
}

export function parseWchMarkers(pages: readonly (readonly PdfLine[])[]): WchStandard[] {
  const { gender, rows } = markerTable(pages);
  const standards = rows.flatMap((row) => standardsOf(row, gender));
  for (const { ageCategory } of AGE_LEVELS) {
    if (!standards.some((s) => s.ageCategory === ageCategory)) throw new Error(`wch-standards: the ${gender} table has no ${ageCategory} standards`);
  }
  return standards;
}

export const WCH_2027_MARKERS = [
  'https://weightliftingcanada.ca/wp-content/uploads/2026/04/2026-Markers-Final-Men-v2.pdf',
  'https://weightliftingcanada.ca/wp-content/uploads/2026/04/2026-Markers-Final-Women-v2.pdf',
] as const;

export function nationalMarkerSets(documents: readonly (readonly (readonly PdfLine[])[])[]): QualifyingTotalSet[] {
  const tables = documents.map(markerTable);
  return (['Senior', 'Junior'] as const).map((ageCategory) => {
    const level = ageCategory === 'Junior' ? 'JR Nat' : 'SR Nat';
    const totals = tables.flatMap(({ gender, rows }) =>
      IWF_SENIOR_CLASSES_2026[gender].map((label) => {
        const weightClass = normalizeWeightClass(label);
        const entries = rows.filter((row) => !row.youthOnly && row.weightClass === weightClass);
        const qualifyingTotal = entries[0]?.cells.get(level);
        if (entries.length !== 1 || !weightClass || !qualifyingTotal) throw new Error(`wch-qualifying-totals: expected one ${level} total for ${gender} ${label}kg`);
        return { ageCategory, gender, weightClass, qualifyingTotal };
      }),
    );
    return canadianChampionship(2027, ageCategory, totals);
  });
}
