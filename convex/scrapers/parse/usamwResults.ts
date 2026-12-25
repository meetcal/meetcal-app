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

export type ParsedResults = { rows: ParsedRow[]; unread: UnreadLine[] };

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

const isPlaced = (texts: readonly string[], placeDigits: RegExp) => placeDigits.test(texts[0] ?? '') && /^\d{1,4}$/.test(texts[1] ?? '') && texts.some((text) => /[A-Za-z]{2}/.test(text));

function readLine(into: ParsedResults, words: readonly PdfWord[], read: () => UsamwResult): void {
  const line = wordsText(words);
  try {
    into.rows.push({ row: read(), line });
  } catch (error) {
    into.unread.push({ line, problem: errorMessage(error) });
  }
}

function classTableResult(ctx: Context, age: string, line: readonly PdfWord[]): UsamwResult {
  const texts = line.map((word) => word.text);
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

function parseClassTables(pages: readonly PdfWord[][], ctx: Context): ParsedResults {
  const parsed: ParsedResults = { rows: [], unread: [] };
  for (const words of pages) {
    let age: string | null = null;
    for (const line of groupLines(words)) {
      const texts = line.map((word) => word.text);
      const heading = /Age Group ([MW]\d+)\s+Weight Category ([\d+]+\+?)/.exec(texts.join(' '));
      if (heading) {
        age = masters(heading[1] ?? '', heading[2]);
        continue;
      }
      if (!age || !isPlaced(texts, /^\d{1,4}$/)) continue;
      const tableAge = age;
      readLine(parsed, line, () => classTableResult(ctx, tableAge, line));
    }
  }
  return parsed;
}

function qMastersResult(ctx: Context, ageCode: string, age: string, line: readonly PdfWord[]): UsamwResult {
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

function parseQMasters(pages: readonly PdfWord[][], ctx: Context): ParsedResults {
  const parsed: ParsedResults = { rows: [], unread: [] };
  for (const words of pages) {
    let table: { ageCode: string; age: string } | null = null;
    for (const line of groupLines(words)) {
      const texts = line.map((word) => word.text);
      const heading = /\bAge Group ([MW]\d+)\b/.exec(texts.join(' '));
      if (heading) {
        const ageCode = heading[1] ?? '';
        const age = masters(ageCode);
        table = age ? { ageCode, age } : null;
        continue;
      }
      if (!table || !isPlaced(texts, /^\d{1,3}$/)) continue;
      const { ageCode, age } = table;
      readLine(parsed, line, () => qMastersResult(ctx, ageCode, age, line));
    }
  }
  return parsed;
}

function parseLoose(pages: readonly PdfWord[][], ctx: Context): ParsedResults {
  const parsed: ParsedResults = { rows: [], unread: [] };
  for (const unsorted of pages) {
    const items = [...unsorted].sort((a, b) => a.y - b.y || a.x - b.x);
    let age: string | null = null;
    let i = 0;
    while (i < items.length) {
      const text = itemAt(items, i).text;
      const lineText = items
        .filter((item) => Math.abs(item.y - itemAt(items, i).y) < 2)
        .map((item) => item.text)
        .join(' ');
      const heading = /Age Group ([MW]\d+)\s+Weight Category ([\d+]+\+?)/.exec(lineText);
      if (heading) age = masters(heading[1] ?? '', heading[2]);
      if (!age || !/^\d{1,4}$/.test(text) || i + 1 >= items.length) {
        i += 1;
        continue;
      }
      const name = /^[A-Z]+/.test(itemAt(items, i + 1).text) ? normalizeResultName(itemAt(items, i + 1).text) : null;
      if (!name) {
        i += 1;
        continue;
      }
      const read: { value: string; isRed: boolean }[] = [];
      let j = i + 2;
      while (j < items.length && read.length < 12) {
        const valueText = itemAt(items, j).text;
        if (valueText === '-') read.push({ value: '0', isRed: false });
        else if (/^\d+\.?\d*$/.test(valueText)) read.push({ value: valueText, isRed: itemAt(items, j).isRed });
        j += 1;
        if (j < items.length) {
          const nextText = itemAt(items, j).text;
          const nextName = j + 1 < items.length ? itemAt(items, j + 1).text : '';
          if (/^\d{2,4}$/.test(nextText) && /^[A-Z]+\s+[A-Za-z]+/.test(nextName)) break;
          if (nextText.includes('Age Group')) break;
        }
      }
      const values = read.slice(bodyWeightIndex(read.map((v) => v.value)));
      if (values.length < 9) {
        parsed.unread.push({ line: wordsText(items.slice(i, j)), problem: `numbers after the name: ${values.length}, not 9` });
        i += 1;
        continue;
      }
      const lifts = values.slice(2, 8).map((v) => attempt(v.value, v.isRed));
      parsed.rows.push({ row: result(ctx, age, name, Number(itemAt(values, 0).value), lifts, whole(itemAt(values, 8).value)), line: wordsText(items.slice(i, j)) });
      i = j;
    }
  }
  return parsed;
}

export function parseUsamwRows(pages: readonly PdfWord[][], meet: string, date: string, adaptive = false): ParsedResults {
  const ctx = { meet, date, adaptive };
  const tables = parseClassTables(pages, ctx);
  if (tables.rows.length) return tables;
  const qmasters = parseQMasters(pages, ctx);
  if (qmasters.rows.length) return qmasters;
  const loose = parseLoose(pages, ctx);
  if (loose.rows.length) return loose;
  return [tables, qmasters, loose].find(({ unread }) => unread.length > 0) ?? loose;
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
  missesUndetected: boolean;
};

export function checkUsamwRows({ rows: parsed, unread }: ParsedResults): UsamwCheck {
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
  return { rows, rejected, unread, missesUndetected: parsed.length > 0 && misses === 0 && totalMismatches * 2 > parsed.length };
}
