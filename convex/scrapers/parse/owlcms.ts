import type { Cell } from '../../lib/xlsx';
import type { PdfLine } from '../lib/pdf';

export type TableCell = { text: string; x: number };
export type TableLine = readonly TableCell[];

export type OwlcmsResult = {
  name: string;
  category: string;
  bodyWeight: number | null;
  team: string | null;
  born: number | null;
  snatch1: number | null;
  snatch2: number | null;
  snatch3: number | null;
  snatchBest: number;
  cj1: number | null;
  cj2: number | null;
  cj3: number | null;
  cjBest: number;
  total: number;
};

export type OwlcmsResults = { title: string | null; date: string | null; results: OwlcmsResult[] };

const FIELDS = ['snatch1', 'snatch2', 'snatch3', 'snatchBest', 'cj1', 'cj2', 'cj3', 'cjBest', 'total'] as const;
type Field = (typeof FIELDS)[number];
const ATTEMPTS = { snatch: ['snatch1', 'snatch2', 'snatch3'], cj: ['cj1', 'cj2', 'cj3'] } as const satisfies Record<string, readonly Field[]>;
const isField = (text: string): text is Field => FIELDS.some((field) => field === text);

type Header = { bornX: number; teamBeforeCategory: boolean; columns: readonly { field: Field; x: number }[] };

const XLSX_COLUMN_WIDTH = 100;
const PDF_COLUMN_TOLERANCE = 14;
const HEADER_MERGE_TOLERANCE = 6;

const LAST_NAME = /^(last name|nom)$/i;
const BORN = /^(born|naiss\.?|naissance|year of birth|yob)$/i;
const ATTEMPT = /^[123]$/;
const BEST = /^max\.?$/i;
const TOTAL = /^total$/i;
const LIFT_NAME = /^(snatch|c&j|clean\s*&\s*jerk|arrach[ée]|[ée]paul[ée]-jet[ée])$/i;
const TEAM = /^(team|[ée]quipe|club)$/i;
const CATEGORY_LABEL = /^cat\.?$/i;

const CATEGORY = /^(?:(SR|JR|JN|J|OPEN|YOUTH|YTH|YT|JUVI|JV|U1[01357]|U2[03]|[A-Z]{2,5}(?:-[A-Z]{2,5})+|OWG)\s+)?([MFW])\s*(>?\d{2,3}\+?)$/i;
const MASTERS_CATEGORY = /^([MFW])(3\d|[4-9]\d)\s*(>?\d{2,3}\+?)$/i;
const BIRTH = /^(\d{4})(?:-\d{2}-\d{2})?$|^\d{1,2}\/\d{1,2}\/(\d{4})$/;
const SESSION_DATE = /(\d{4}-\d{2}-\d{2})\s+\d{1,2}(?::|\s*h\s*)\d{2}/;
const SLASH_DATE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_RANGE = /^\d{4}-\d{2}-\d{2}\s*[-–]\s*(\d{4}-\d{2}-\d{2})$/;
const TITLE_LABEL = /^(name|nom)\s*:$/i;
const DATE_LABEL = /^date\s*:$/i;
const GROUP_MARK = /\s*\([A-Z]\)$/;
const LEADING_LOT = /^\d+\s+/;

const pdfTableLines = (pages: readonly (readonly PdfLine[])[]): TableLine[] =>
  pages.flatMap((page) => page.map((line) => line.runs.map((run) => ({ text: run.text.trim(), x: run.x })).filter((cell) => cell.text !== '')));

const xlsxTableLines = (rows: readonly (readonly Cell[])[]): TableLine[] =>
  rows.map((row) =>
    row.flatMap((cell, index) => {
      const text = String(cell).trim();
      return text === '' ? [] : [{ text, x: index * XLSX_COLUMN_WIDTH }];
    }),
  );

export function categoryLabel(category: string): string | null {
  const masters = MASTERS_CATEGORY.exec(category.trim());
  if (masters) {
    const start = Number(masters[2]);
    return `Masters (${start}-${start + 4}) ${genderWord(masters[1] ?? '')} ${classLabel(masters[3] ?? '')}`;
  }
  const match = CATEGORY.exec(category.trim());
  if (!match) return null;
  return `${groupWord(match[1])} ${genderWord(match[2] ?? '')} ${classLabel(match[3] ?? '')}`;
}

function genderWord(letter: string): string {
  return letter.toUpperCase() === 'M' ? "Men's" : "Women's";
}

function classLabel(value: string): string {
  const heavy = value.startsWith('>') || value.endsWith('+');
  return `${value.replace(/[>+]/g, '')}${heavy ? '+' : ''}kg`;
}

function groupWord(group: string | undefined): string {
  switch ((group ?? 'OPEN').toUpperCase()) {
    case 'SR':
      return 'Senior';
    case 'JR':
    case 'JN':
    case 'J':
    case 'U20':
      return 'Junior';
    case 'U23':
      return 'Under 23';
    case 'YOUTH':
    case 'YTH':
    case 'YT':
    case 'U17':
      return 'Under 17';
    case 'JUVI':
    case 'JV':
    case 'U15':
      return 'Under 15';
    case 'U13':
      return 'Under 13';
    case 'U11':
      return 'Under 11';
    case 'U10':
      return 'Under 10';
    default:
      return 'Open';
  }
}

const isCategory = (text: string) => CATEGORY.test(text) || MASTERS_CATEGORY.test(text);

const decimal = (text: string): number | null => {
  const value = Number(text.replace(',', '.'));
  return text.trim() !== '' && Number.isFinite(value) ? value : null;
};

function attemptValue(text: string | undefined): number | null {
  if (text === undefined) return null;
  const missed = /^\((-?\d+(?:[.,]\d+)?)\)$/.exec(text);
  if (missed) return -Math.abs(decimal(missed[1] ?? '') ?? 0);
  return decimal(text);
}

const isHeaderLabel = (text: string) => ATTEMPT.test(text) || BEST.test(text) || TOTAL.test(text) || LIFT_NAME.test(text);

function headerFields(cells: readonly TableCell[], bornX: number): { field: Field; x: number }[] {
  const labels = cells
    .filter((cell) => cell.x > bornX && isHeaderLabel(cell.text))
    .sort((a, b) => a.x - b.x)
    .filter((cell, index, all) => index === 0 || !(Math.abs(cell.x - (all[index - 1]?.x ?? -Infinity)) <= HEADER_MERGE_TOLERANCE && cell.text === all[index - 1]?.text));
  const columns: { field: Field; x: number }[] = [];
  let lift: 'snatch' | 'cj' | null = null;
  for (const label of labels) {
    if (TOTAL.test(label.text)) {
      if (!columns.some((column) => column.field === 'total')) columns.push({ field: 'total', x: label.x });
      continue;
    }
    if (label.text === '1') lift = lift === null ? 'snatch' : 'cj';
    if (lift === null) continue;
    const afterThird = columns[columns.length - 1]?.field === `${lift}3`;
    if (LIFT_NAME.test(label.text) && !afterThird) continue;
    const field = BEST.test(label.text) || LIFT_NAME.test(label.text) ? `${lift}Best` : `${lift}${label.text}`;
    if (isField(field) && !columns.some((column) => column.field === field)) columns.push({ field, x: label.x });
  }
  return columns;
}

const isDataLine = (line: TableLine) => line.some((cell) => isCategory(cell.text)) || line.some((cell) => LAST_NAME.test(cell.text));

function headerAt(lines: readonly TableLine[], index: number): Header | null {
  const line = lines[index] ?? [];
  if (!line.some((cell) => LAST_NAME.test(cell.text))) return null;
  const born = line.find((cell) => BORN.test(cell.text));
  if (born === undefined) return null;
  const neighbours = [lines[index - 1], lines[index + 1], lines[index + 2]].filter((other): other is TableLine => other !== undefined && !isDataLine(other));
  const columns = headerFields([...line, ...neighbours.flat()], born.x);
  const has = (...fields: Field[]) => fields.some((field) => columns.some((column) => column.field === field));
  if (!has('total') || !has('snatchBest', 'snatch3') || !has('cjBest', 'cj3')) return null;
  const team = line.find((cell) => TEAM.test(cell.text));
  const category = line.find((cell) => CATEGORY_LABEL.test(cell.text));
  return { bornX: born.x, teamBeforeCategory: team !== undefined && category !== undefined && team.x < category.x, columns };
}

function nearestField(header: Header, x: number, tolerance: number): Field | null {
  let best: { field: Field; distance: number } | null = null;
  for (const column of header.columns) {
    const distance = Math.abs(column.x - x);
    if (distance <= tolerance && (best === null || distance < best.distance)) best = { field: column.field, distance };
  }
  return best?.field ?? null;
}

function rowAt(line: TableLine, header: Header, tolerance: number): OwlcmsResult | null {
  const categoryIndex = line.findIndex((cell) => isCategory(cell.text));
  if (categoryIndex < 1) return null;
  const bornIndex = line.findIndex((cell, index) => index > categoryIndex && BIRTH.test(cell.text));
  if (bornIndex < 0) return null;
  const texts = line.slice(0, categoryIndex).filter((cell) => decimal(cell.text) === null);
  const leadingTeam = header.teamBeforeCategory && texts.length >= 3 ? texts[texts.length - 1] : undefined;
  const names = leadingTeam === undefined ? texts : texts.slice(0, -1);
  if (names.length === 0) return null;
  const between = line.slice(categoryIndex + 1, bornIndex);
  const weight = between[0] === undefined ? null : decimal(between[0].text);
  const team = leadingTeam?.text ?? (weight === null ? between : between.slice(1)).map((cell) => cell.text).join(' ').trim();
  const values = new Map<Field, string>();
  for (const cell of line.slice(bornIndex + 1)) {
    const field = nearestField(header, cell.x, tolerance);
    if (field !== null && !values.has(field)) values.set(field, cell.text);
  }
  if (!values.has('total')) return null;
  const birth = BIRTH.exec(line[bornIndex]?.text ?? '');
  const [last, ...first] = names.map((cell) => cell.text.replace(GROUP_MARK, '').replace(LEADING_LOT, ''));
  const attempts = (lift: 'snatch' | 'cj') => ATTEMPTS[lift].map((field) => attemptValue(values.get(field)));
  const best = (lift: 'snatch' | 'cj') => {
    const written = attemptValue(values.get(`${lift}Best`));
    return Math.max(0, written ?? Math.max(0, ...attempts(lift).filter((value): value is number => value !== null)));
  };
  const [snatch1, snatch2, snatch3] = attempts('snatch');
  const [cj1, cj2, cj3] = attempts('cj');
  return {
    name: [...first, last].join(' ').replace(/\s+/g, ' ').trim(),
    category: line[categoryIndex]?.text ?? '',
    bodyWeight: weight,
    team: team === '' ? null : team,
    born: birth === null ? null : Number(birth[1] ?? birth[2]),
    snatch1: snatch1 ?? null,
    snatch2: snatch2 ?? null,
    snatch3: snatch3 ?? null,
    snatchBest: best('snatch'),
    cj1: cj1 ?? null,
    cj2: cj2 ?? null,
    cj3: cj3 ?? null,
    cjBest: best('cj'),
    total: Math.max(0, attemptValue(values.get('total')) ?? 0),
  };
}

const FIRST_OWLCMS_YEAR = 2000;

function calendarDay(year: string, month: string, day: string): string | null {
  const [y, m, d] = [Number(year), Number(month), Number(day)];
  if (y < FIRST_OWLCMS_YEAR) return null;
  const [first, second] = m > 12 && d <= 12 ? [d, m] : [m, d];
  const when = new Date(Date.UTC(y, first - 1, second));
  if (when.getUTCFullYear() !== y || when.getUTCMonth() !== first - 1 || when.getUTCDate() !== second) return null;
  return when.toISOString().slice(0, 10);
}

const dayOf = (iso: string | undefined): string | null => {
  const [year = '', month = '', day = ''] = (iso ?? '').split('-');
  return calendarDay(year, month, day);
};

function isoFromSlash(text: string): string | null {
  const match = SLASH_DATE.exec(text.trim());
  if (!match) return null;
  return calendarDay(match[3] ?? '', match[1] ?? '', match[2] ?? '');
}

function meetFacts(lines: readonly TableLine[]): { title: string | null; date: string | null } {
  let title: string | null = null;
  let labelledDate: string | null = null;
  let lastSession: string | null = null;
  let rangeEnd: string | null = null;
  for (const line of lines) {
    for (const [index, cell] of line.entries()) {
      const next = line[index + 1]?.text ?? null;
      if (title === null && TITLE_LABEL.test(cell.text) && next !== null && !next.endsWith(':')) title = next;
      if (labelledDate === null && DATE_LABEL.test(cell.text) && next !== null) labelledDate = ISO_DATE.test(next) ? dayOf(next) : isoFromSlash(next);
      rangeEnd ??= dayOf(DATE_RANGE.exec(cell.text)?.[1]);
      const session = dayOf(SESSION_DATE.exec(cell.text)?.[1]);
      if (session !== null && (lastSession === null || session > lastSession)) lastSession = session;
    }
  }
  return { title: title ?? lines.find((line) => line.length > 0)?.[0]?.text ?? null, date: rangeEnd ?? lastSession ?? labelledDate };
}

const resultKey = (result: OwlcmsResult) => JSON.stringify([result.name.toLowerCase(), result.category.toUpperCase()]);

export function owlcmsResults(lines: readonly TableLine[], tolerance: number): OwlcmsResults {
  const results = new Map<string, OwlcmsResult>();
  let header: Header | null = null;
  for (const [index, line] of lines.entries()) {
    header = headerAt(lines, index) ?? header;
    if (header === null) continue;
    const result = rowAt(line, header, tolerance);
    if (result !== null && !results.has(resultKey(result))) results.set(resultKey(result), result);
  }
  return { ...meetFacts(lines), results: [...results.values()] };
}

export const owlcmsPdfResults = (pages: readonly (readonly PdfLine[])[]): OwlcmsResults => owlcmsResults(pdfTableLines(pages), PDF_COLUMN_TOLERANCE);

export function owlcmsXlsxResults(sheets: readonly { name: string; rows: readonly (readonly Cell[])[] }[]): OwlcmsResults {
  const lines = sheets.flatMap((sheet) => xlsxTableLines(sheet.rows));
  return owlcmsResults(lines, 0);
}
