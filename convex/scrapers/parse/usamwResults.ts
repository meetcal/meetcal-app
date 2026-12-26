import { errorMessage } from '../../lib/errors';
import { itemAt } from '../../lib/json';
import { resultProblems } from '../../lib/plausible';
import { pyInt } from '../lib/numbers';

export type PdfWord = { text: string; x: number; y: number; isRed: boolean };

export type UsamwResult = {
  adaptive: boolean;
  age: string;
  bodyWeight: number;
  snatch1: number;
  snatch2: number;
  snatch3: number;
  snatchBest: number;
  cj1: number;
  cj2: number;
  cj3: number;
  cjBest: number;
  total: number;
  date: string;
  eventId: string;
  federation: 'USAMW';
  meet: string;
  name: string;
};

function masters(ageCode: string, weightCategory?: string): string | null {
  const match = /^([MW])(\d+)$/.exec(ageCode);
  if (!match) return null;
  const gender = match[1] === 'W' ? "Women's" : "Men's";
  const start = Math.floor(Number(match[2]) / 5) * 5;
  return `${gender} Masters (${start}-${start + 4})${weightCategory === undefined ? '' : ` ${weightCategory}kg`}`;
}

export function inferWeightCategory(ageCode: string, bodyWeight: number, date: string): string | null {
  const match = /^([MW])\d+$/.exec(ageCode);
  if (!match) return null;
  const after = date >= '2026-08-01';
  const classes = match[1] === 'M' ? (after ? [60, 65, 70, 75, 85, 95, 110] : [60, 65, 71, 79, 88, 94, 110]) : after ? [49, 53, 57, 61, 69, 77, 86] : [48, 53, 58, 63, 69, 77, 86];
  const fits = classes.find((weightClass) => bodyWeight <= weightClass);
  return fits === undefined ? `${classes[classes.length - 1]}+` : String(fits);
}

const ADAPTIVE_MARKER = /\s*\(ADT\d*\)\s*|\s*\[ADT\d*\]\s*|\s*\(adaptive\)\s*/gi;
const BARE_ADAPTIVE_MARKER = /(^|\s)ADT\d*(?=\s|$)/g;

export function normalizeResultName(raw: string): string | null {
  const clean = raw.replace(ADAPTIVE_MARKER, ' ').replace(BARE_ADAPTIVE_MARKER, ' ').trim();
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length < 2) return null;
  let firstNameIndex = parts.findIndex((part) => part !== part.toUpperCase());
  if (firstNameIndex === -1) firstNameIndex = parts.length - 1;
  const lastName = parts
    .slice(0, firstNameIndex)
    .map((part) => part.slice(0, 1).toUpperCase() + part.slice(1).toLowerCase())
    .join(' ');
  return `${parts.slice(firstNameIndex).join(' ')} ${lastName}`.trim();
}

function whole(text: string): number {
  const value = pyInt(text);
  if (value === null) throw new Error(`not a number: ${text}`);
  return value;
}

const attempt = (text: string, isRed: boolean) => (isRed ? -whole(text) : whole(text));
const attemptWord = (word: PdfWord) => (word.text === '-' ? 0 : attempt(word.text, word.isRed));
const bestPositive = (values: number[]) => Math.max(0, ...values.filter((value) => value > 0));

export const slugEventId = (meet: string, date: string) =>
  `${meet
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')}-${date}`;

export function groupLines(words: readonly PdfWord[]): PdfWord[][] {
  const lines: PdfWord[][] = [];
  for (const word of [...words].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const last = lines[lines.length - 1];
    if (!last || Math.abs(itemAt(last, 0).y - word.y) >= 2) lines.push([word]);
    else last.push(word);
  }
  for (const line of lines) line.sort((a, b) => a.x - b.x);
  return lines;
}

type Context = { meet: string; date: string; adaptive: boolean };

export type ParsedRow = { row: UsamwResult; line: string };

export type UnreadLine = { line: string; problem: string };

export type ParsedResults = { rows: ParsedRow[]; unread: UnreadLine[]; unplaced: string[] };

const wordsText = (words: readonly PdfWord[]) => words.map((word) => (word.isRed ? `${word.text}*` : word.text)).join(' ');

const BODY_WEIGHT = /^\d+\.\d+$/;

function bodyWeightIndex(texts: readonly string[]): number {
  return !BODY_WEIGHT.test(texts[0] ?? '') && /^\d+$/.test(texts[0] ?? '') && BODY_WEIGHT.test(texts[1] ?? '') ? 1 : 0;
}

function result(ctx: Context, age: string, name: string, bodyWeight: number, lifts: number[], total: number): UsamwResult {
  const [snatch1 = 0, snatch2 = 0, snatch3 = 0, cj1 = 0, cj2 = 0, cj3 = 0] = lifts;
  return {
    adaptive: ctx.adaptive,
    age,
    bodyWeight,
    cj1,
    cj2,
    cj3,
    cjBest: bestPositive([cj1, cj2, cj3]),
    date: ctx.date,
    eventId: slugEventId(ctx.meet, ctx.date),
    federation: 'USAMW',
    meet: ctx.meet,
    name,
    snatch1,
    snatch2,
    snatch3,
    snatchBest: bestPositive([snatch1, snatch2, snatch3]),
    total,
  };
}

const PLACE = /^[=T#]?\d{1,4}\.?$/;
const LOT = /^\d+$/;
const NUMBER_CELL = /^(?:\d+\.?\d*|-)$/;
const NO_PLACE = /^(?:[-–—]|DQ|DSQ|DNF|DNS)$/i;
const NUMBERS_OF_A_RESULT = 5;
const COLUMNS_AFTER_BODY_WEIGHT = 7;
const AGE_CODE = /^[MW]\d{2}$/i;

const numberCells = (texts: readonly string[]) => texts.filter((text) => NUMBER_CELL.test(text)).length;

const hasAName = (texts: readonly string[]) => texts.some((text) => /[A-Za-z]{2}/.test(text));

const isPlaced = ([place = '', lot = '', ...others]: readonly string[]) =>
  PLACE.test(place) && hasAName([lot, ...others]) && (LOT.test(lot) || numberCells(others) >= NUMBERS_OF_A_RESULT);

function looksLikeAResult([, lot = '', ...others]: readonly string[]): boolean {
  const cells = [lot, ...others];
  if (!hasAName(cells)) return false;
  const bodyWeight = cells.findIndex((text) => BODY_WEIGHT.test(text));
  if (bodyWeight !== -1 && cells.length - 1 - bodyWeight >= COLUMNS_AFTER_BODY_WEIGHT) return true;
  return LOT.test(lot) && !cells.some((text) => AGE_CODE.test(text)) && numberCells(others) >= NUMBERS_OF_A_RESULT;
}

const isWithoutAPlace = (texts: readonly string[]) =>
  NO_PLACE.test(texts[0] ?? '') && (looksLikeAResult(texts) || (LOT.test(texts[1] ?? '') && hasAName(texts.slice(2))));

const NO_HEADING = 'no age group heading above it on its page';
const UNREADABLE_HEADING = 'the age group heading above it could not be read';

function requirePlaceAndLot(texts: readonly string[]): void {
  if (!PLACE.test(texts[0] ?? '')) throw new Error(`not a place: ${texts[0]}`);
  if (!LOT.test(texts[1] ?? '')) throw new Error('no lot number after the place');
}

type ReadLine<Heading> = (heading: Heading, line: readonly PdfWord[]) => UsamwResult;

function readPage<Heading>(into: ParsedResults, words: readonly PdfWord[], headingAt: (text: string) => Heading | null | undefined, read: ReadLine<Heading>): void {
  let heading: Heading | null | undefined;
  const headless: PdfWord[][] = [];
  for (const line of groupLines(words)) {
    const texts = line.map((word) => word.text);
    const next = headingAt(texts.join(' '));
    if (next !== undefined) {
      heading = next;
      continue;
    }
    if (isWithoutAPlace(texts)) into.unplaced.push(wordsText(line));
    else if (!isPlaced(texts) && !looksLikeAResult(texts)) continue;
    else if (heading === undefined) headless.push(line);
    else if (heading === null) into.unread.push({ line: wordsText(line), problem: UNREADABLE_HEADING });
    else readLine(into, line, heading, read);
  }
  const continuesATable = headless.some((line) => looksLikeAResult(line.map((word) => word.text)));
  if (continuesATable) into.unread.push(...headless.map((line) => ({ line: wordsText(line), problem: NO_HEADING })));
}

function readLine<Heading>(into: ParsedResults, words: readonly PdfWord[], heading: Heading, read: ReadLine<Heading>): void {
  const line = wordsText(words);
  try {
    into.rows.push({ row: read(heading, words), line });
  } catch (error) {
    into.unread.push({ line, problem: errorMessage(error) });
  }
}

function classTableResult(ctx: Context, age: string, line: readonly PdfWord[]): UsamwResult {
  const texts = line.map((word) => word.text);
  requirePlaceAndLot(texts);
  const firstNumber = texts.findIndex((text, index) => index >= 3 && /^\d/.test(text));
  const natIndex = firstNumber - 1;
  if (natIndex <= 2 || !/^[A-Z]{3}$/.test(texts[natIndex] ?? '') || /^ADT/.test(texts[natIndex] ?? '')) throw new Error('no nationality before the numbers');
  const after = line.slice(natIndex + 1);
  const data = after.slice(bodyWeightIndex(after.map((word) => word.text)));
  return tableResult(ctx, age, normalizeResultName(texts.slice(2, natIndex).join(' ')), data, 9);
}

function tableResult(ctx: Context, age: string, name: string | null, data: readonly PdfWord[], columns: number): UsamwResult {
  if (!name) throw new Error('no first and last name');
  if (data.length < columns) throw new Error(`columns after the name: ${data.length}, not ${columns}`);
  const bodyWeight = itemAt(data, 0).text;
  if (!/^\d+\.?\d*$/.test(bodyWeight)) throw new Error(`not a body weight: ${bodyWeight}`);
  return result(ctx, age, name, Number(bodyWeight), data.slice(2, 8).map(attemptWord), whole(itemAt(data, 8).text));
}

const AGE_HEADING = /\bage\W*groups?\W*[mw]?\d|\bage\W*groups?\W+(?!(?:weight|body|name|lot|rank|place|nat|nation|team|club|snatch|total)\b)\w|^\W*age\W*groups?\W*(?:weight\W*category\W*)?$/i;
const CLASS_HEADING = /\bweight\W*category\W*\d|\bweight\W*category\W+(?!(?:body|name|lot|rank|place|nat|nation|team|club|snatch|total)\b)\w|^\W*weight\W*category\W*$/i;

function classOfHeading(text: string): string | null | undefined {
  if (!AGE_HEADING.test(text) && !CLASS_HEADING.test(text)) return undefined;
  const heading = /age group ([mw]\d+)\s+weight category ([\d+]+\+?)/i.exec(text);
  return heading && masters((heading[1] ?? '').toUpperCase(), heading[2]);
}

function parseClassTables(pages: readonly PdfWord[][], ctx: Context): ParsedResults {
  const parsed: ParsedResults = { rows: [], unread: [], unplaced: [] };
  for (const words of pages) readPage(parsed, words, classOfHeading, (age, line) => classTableResult(ctx, age, line));
  return parsed;
}

function qMastersResult(ctx: Context, ageCode: string, age: string, line: readonly PdfWord[]): UsamwResult {
  requirePlaceAndLot(line.map((word) => word.text));
  const weightIndex = line.findIndex((word, index) => index >= 2 && word.x >= 275 && BODY_WEIGHT.test(word.text));
  if (weightIndex < 4) throw new Error('no body weight in its column');
  const name = normalizeResultName(
    line
      .slice(2, weightIndex)
      .filter((word) => word.x < 185)
      .map((word) => word.text)
      .join(' '),
  );
  const data = line.slice(weightIndex);
  const weightCategory = inferWeightCategory(ageCode, Number(itemAt(data, 0).text), ctx.date);
  const row = tableResult(ctx, (weightCategory && masters(ageCode, weightCategory)) || age, name, data, 10);
  whole(itemAt(data, 1).text);
  return row;
}

type AgeGroup = { ageCode: string; age: string };

function ageGroupOfHeading(text: string): AgeGroup | null | undefined {
  if (!AGE_HEADING.test(text)) return undefined;
  const ageCode = (/\bage group ([mw]\d+)\b/i.exec(text)?.[1] ?? '').toUpperCase();
  const age = masters(ageCode);
  return age === null ? null : { ageCode, age };
}

function parseQMasters(pages: readonly PdfWord[][], ctx: Context): ParsedResults {
  const parsed: ParsedResults = { rows: [], unread: [], unplaced: [] };
  for (const words of pages) readPage(parsed, words, ageGroupOfHeading, ({ ageCode, age }, line) => qMastersResult(ctx, ageCode, age, line));
  return parsed;
}

const isAboutTheLineItself = ({ problem }: UnreadLine) => problem !== NO_HEADING && problem !== UNREADABLE_HEADING;

export function parseUsamwRows(pages: readonly PdfWord[][], meet: string, date: string, adaptive = false): ParsedResults {
  const ctx = { meet, date, adaptive };
  const tables = parseClassTables(pages, ctx);
  if (tables.rows.length) return tables;
  const qmasters = parseQMasters(pages, ctx);
  if (qmasters.rows.length) return qmasters;
  return [tables, qmasters].find(({ unread }) => unread.some(isAboutTheLineItself)) ?? (tables.unread.length ? tables : qmasters);
}

export const BODY_WEIGHT_RANGE = { min: 20, max: 250 } as const;

export function usamwRowProblems(row: UsamwResult): string[] {
  const problems: string[] = [];
  if (!(row.bodyWeight >= BODY_WEIGHT_RANGE.min && row.bodyWeight <= BODY_WEIGHT_RANGE.max)) problems.push(`body weight ${row.bodyWeight}`);
  for (const [label, attempts] of [
    ['snatch', [row.snatch1, row.snatch2, row.snatch3]],
    ['clean & jerk', [row.cj1, row.cj2, row.cj3]],
  ] as const) {
    const taken = attempts.filter((value) => value !== 0).map(Math.abs);
    if (taken.some((value, index) => index > 0 && value < (taken[index - 1] ?? value))) problems.push(`${label} attempts ${attempts.join(', ')} go down`);
  }
  return [...problems, ...resultProblems(row)];
}

export type UsamwCheck = {
  rows: UsamwResult[];
  rejected: { line: string; name: string; problems: string[] }[];
  unread: UnreadLine[];
  unplaced: string[];
  missesUndetected: boolean;
};

export function checkUsamwRows({ rows: parsed, unread, unplaced }: ParsedResults): UsamwCheck {
  const rows: UsamwResult[] = [];
  const rejected: UsamwCheck['rejected'] = [];
  let totalMismatches = 0;
  let misses = 0;
  for (const { row, line } of parsed) {
    const lifts = [row.snatch1, row.snatch2, row.snatch3, row.cj1, row.cj2, row.cj3];
    misses += lifts.filter((value) => value < 0).length;
    const problems = usamwRowProblems(row);
    if (problems.some((problem) => problem.startsWith('total ') && problem.includes(' is not '))) totalMismatches += 1;
    if (problems.length) rejected.push({ line, name: row.name, problems });
    else rows.push(row);
  }
  return { rows, rejected, unread, unplaced, missesUndetected: parsed.length > 0 && misses === 0 && totalMismatches * 2 > parsed.length };
}
