import type { TableCell, TableLine } from './owlcms';
import type { LiftField } from './wchPerformance';

export const NAME_HEADER = /^(?:last(?: ?name)?|surname|athlete(?: name)?|noms?|name(?:\s*\/\s*nom)?)$/i;
const FIRST = /^(?:first(?: ?name)?|given name|pr[ée]nom)$/i;
const BORN = /^(?:born|naiss?\.?|naissance|birth date|year of birth|y\.?\s*o\.?\s*b\.?|d\.?o\.?b\.?\s*\/?)$/i;
const TEAM = /^(?:team|[ée]quipe|club|club[ /]prov\.?|prov\.?|province|team\s*\/.*)$/i;
const CATEGORY = /^(?:bwc|sex\/\s*cat|(?:weight )?cat\.?|class|category|cat[ée]gorie)$/i;
const SEX = /^(?:male\/female|gen\.?|genre|gend(?:er)?|sexe?|m\/f|x)$/i;
const BODY = /^(?:b\.?\s*w\.?|bwt(?:-\s*kg)?|bdw|body ?weight|mass|poids|p\.?c\.?|kgs|bw\s*\/.*)$/i;
const SNATCH = /^(?:(?:best |top )?sn(?:atch)?(?: best)?|arr\.?|arrach[ée])(?:\s*\/.*)?$/i;
const CJ = /^(?:(?:best |top )?cj(?: best)?|[ée]paul[ée]-jet[ée]|[ée]\.?[-& ]*j(?:et[ée])?\.?|c\s*&\s*j|clean\s*(?:&|and|\+)\s*jerk)(?:\s*\/.*)?$/i;
const BEST = /^(?:max\.?|best|meilleur)$/i;
const TOTAL = /^total\b/i;
const ATTEMPT = /^(?:(?:s|sn|snatch|cj|c&j)\s*#?)?([123])$/i;
const HEADER_PARTS =
  /^(?:É\.-JETÉ TOTAL RG SINCLAIR|NAIS PROV|First Name Club Prov\.|Male\/Female Surname|Lot Start Surname|Lot Surname|Surname Firstname|Firstname Cat BWT|(?:Top CJ|Best) Total(?: .+)?|Y\.?\s*o\.?\s*b\.? (?:BWT|Sn1)|Best Sn Best CJ)$/i;
const COLUMN_PARTS = /First Name|Club Prov\.|É\.-JETÉ|NAIS|PROV|male\/female|surname|firstname|cat|top cj|best sn|best cj|best|total|y\.?\s*o\.?\s*b\.?|bwt|sn1/gi;
const JOINED_MISSES = /^\(\d{1,3}\)(?:\s+\(\d{1,3}\)){1,2}$/;
const ATTEMPT_AND_BLANK = /^-?\d{1,3}\s+-$/;
export const PDF_COLUMN_TOLERANCE = 18;

type Column = { field: LiftField; x: number };

export type Header = {
  names: 'firstLast' | 'lastFirst' | 'full';
  nameX: number;
  firstNameX?: number;
  snatchRankX?: number;
  rankPositions: number[];
  beforeName?: number;
  category?: number;
  body?: number;
  sex?: number;
  born?: number;
  team?: number;
  province?: number;
  teamColumn: boolean;
  columns: Column[];
  unsigned: boolean;
  pounds: boolean;
};

export function pdfCells(run: { text: string; x: number; end: number }): TableCell[] {
  const text = run.text.trim();
  if (!text) return [];
  const parts = HEADER_PARTS.test(text) ? COLUMN_PARTS : JOINED_MISSES.test(text) || ATTEMPT_AND_BLANK.test(text) ? /\S+/g : null;
  if (!parts) return [{ text, x: run.x, end: run.end }];
  return [...text.matchAll(parts)].map((part) => ({ text: part[0], x: run.x + ((run.end - run.x) * part.index) / text.length }));
}

const isBest = (text: string) => BEST.test(text) || SNATCH.test(text) || CJ.test(text);

function liftColumns(labels: TableLine, total: TableCell): Column[] {
  const columns: Column[] = [];
  const lifts = ['snatch', 'cj'] as const;
  let step = 1;
  let at = 0;
  for (const cell of labels) {
    if (cell.x >= total.x) break;
    const number = ATTEMPT.exec(cell.text)?.[1];
    if (number === '1' && step === 4) {
      at++;
      step = 1;
    }
    const lift = lifts[at];
    if (!lift) break;
    if ((number === '1' || number === '2' || number === '3') && +number === step) {
      columns.push({ field: `${lift}${number}`, x: cell.x });
      step++;
    } else if ((step === 4 || step === 3) && isBest(cell.text)) {
      columns.push({ field: `${lift}Best`, x: cell.x });
      at++;
      step = 1;
    }
  }
  if (!columns.some((column) => column.field === 'cj3')) return [];
  columns.push({ field: 'total', x: total.x });
  return columns;
}

function repeatedAttempts(line: TableLine): TableLine {
  const lifts = line.filter((c) => /^(s|sn|c&j|cj)$/i.test(c.text));
  if (lifts.length !== 6 || !lifts.every((cell, i) => (i < 3 ? /^s/i.test(cell.text) : /^c/i.test(cell.text)))) return [];
  return lifts.map((cell, i) => ({ x: cell.x, text: String((i % 3) + 1) }));
}

export function isNameHeader(line: TableLine): boolean {
  return (
    line.some((cell) => NAME_HEADER.test(cell.text) && (cell.text.toLowerCase() !== 'athlete' || line.some((c) => CATEGORY.test(c.text)))) ||
    (line.some((cell) => FIRST.test(cell.text)) && line.some((cell) => /^lot$/i.test(cell.text)) && line.some((cell) => CATEGORY.test(cell.text)))
  );
}

function summaryColumns(context: TableLine[], total: TableCell): Column[] {
  for (const line of context) {
    const snatch = line.find((cell) => SNATCH.test(cell.text));
    const cj = line.find((cell) => CJ.test(cell.text));
    if (!snatch || !cj || snatch.x >= cj.x || cj.x >= total.x) continue;
    return [
      { field: 'snatchBest', x: snatch.x },
      { field: 'cjBest', x: cj.x },
      { field: 'total', x: total.x },
    ];
  }
  return [];
}

export function headerAt(lines: readonly TableLine[], index: number): Header | null {
  const line = lines[index] ?? [];
  if (/^(?:rg|rk)\.?$/i.test(line[0]?.text ?? '') && line.some((cell) => /^sinclair$/i.test(cell.text))) return null;
  const first = line.find((cell) => FIRST.test(cell.text));
  const last = line.find((cell) => NAME_HEADER.test(cell.text)) ?? (first && line.find((cell) => /^lot$/i.test(cell.text)));
  if (!last) return null;
  const neighbours = [lines[index - 1], lines[index + 1], lines[index - 2], lines[index + 2]].filter(
    (row): row is TableLine => !!row && !row.some((c) => NAME_HEADER.test(c.text)) && !row.some((c) => /^\d{4}$/.test(c.text)),
  );
  const context = [line, ...neighbours];
  const candidates = context.flat();
  const labelRows = context.filter((row) => row === line || !row.some((cell) => /^[-+]?\d+(?:[.,]\d+)?$/.test(cell.text) && !ATTEMPT.test(cell.text)));
  const attempts = (cells: TableLine) => cells.map((c) => ATTEMPT.exec(c.text)?.[1]).join('');
  const numberedLabels =
    labelRows.find((cells) => attempts(cells).length >= 5) ??
    labelRows
      .filter((cells) => attempts(cells) === '123')
      .flat()
      .sort((a, b) => a.x - b.x);
  const labels = numberedLabels.length ? numberedLabels : repeatedAttempts(line);
  const numbered = labels.filter((c) => ATTEMPT.test(c.text));
  const start = numbered[numbered.length - 1]?.x ?? last.x;
  const total = candidates.find((c) => TOTAL.test(c.text) && c.x > start);
  if (!total) return null;
  const columns = labels.length ? liftColumns(labels, total) : summaryColumns(context, total);
  if (columns.length === 0) return null;
  const snatch = columns.find((column) => column.field === 'snatchBest');
  const cj = columns.find((column) => column.field === 'cj1');
  const rankPositions = candidates.filter((cell) => cell.x > (columns[0]?.x ?? total.x) && cell.x < total.x && /^(?:rank|rang|rg\.?|g|#)$/i.test(cell.text)).map((cell) => cell.x);
  const snatchRankX = snatch && cj && rankPositions.find((x) => x > snatch.x && x < cj.x);
  const nameX = Math.min(last.x, first?.x ?? last.x);
  const beforeName = [...line].reverse().find((cell) => cell.x < nameX && /^(?:sort|tirage|draw|lot|tas|# fed\.)$/i.test(cell.text))?.x;
  const label = (pattern: RegExp) => candidates.find((cell) => cell.x < (columns[0]?.x ?? total.x) && pattern.test(cell.text));
  const category = label(CATEGORY)?.x;
  const body = label(BODY)?.x;
  const sex = label(SEX)?.x;
  const born = label(BORN)?.x;
  const teamHeader = label(TEAM);
  const team = teamHeader?.x;
  const province = label(/^(?:prov\.?|province)$/i)?.x;
  const unsigned =
    last.text.includes('/') ||
    line.some((c) => /^(?:p\.c\.|y o b|male\/female)$/i.test(c.text)) ||
    (!!label(/^session$/i) && !!label(/^dob$/i) && !!label(/^sex$/i) && rankPositions.length >= 2) ||
    (/^name$/i.test(last.text) && !!label(/^gender$/i) && !!label(/^yob$/i));
  return {
    names: first ? (first.x < last.x ? 'firstLast' : 'lastFirst') : 'full',
    nameX,
    firstNameX: first?.x,
    snatchRankX,
    rankPositions,
    beforeName,
    category,
    body,
    sex,
    born,
    team,
    province,
    teamColumn: /^(?:team|[ée]quipe)$/i.test(teamHeader?.text ?? ''),
    columns,
    unsigned,
    pounds: !!label(/\bLBS\b/i),
  };
}

export function nearestCell(line: TableLine, x: number | undefined, tolerance: number): TableCell | undefined {
  if (x === undefined) return undefined;
  let best: TableCell | undefined;
  let gap = tolerance;
  for (const cell of line) {
    const distance = Math.abs(cell.x - x);
    if (distance <= gap) {
      best = cell;
      gap = distance;
    }
  }
  return best;
}

export function belongsToNeighbour(line: TableLine, header: Header, cell: TableCell, column: number, tolerance: number): boolean {
  const distance = Math.abs(column - cell.x);
  const neighbours = [
    header.nameX,
    header.firstNameX,
    header.team,
    header.province,
    header.born,
    header.category,
    header.body,
    header.sex,
    header.columns[0]?.x,
  ];
  return neighbours.some((x) => x !== undefined && x !== column && Math.abs(x - cell.x) <= distance && nearestCell(line, x, tolerance) === cell);
}

export function snatchRank(line: TableLine, header: Header, tolerance: number): number | null {
  const x = header.snatchRankX;
  if (x === undefined) return null;
  const rank = nearestCell(line, x, tolerance);
  if (!rank || !/^(?:\(\d+\)|\d+)$/.test(rank.text)) return null;
  const gap = Math.abs(rank.x - x);
  if (header.columns.some((column) => Math.abs(column.x - rank.x) <= gap)) return null;
  return Number(rank.text.replace(/[()]/g, ''));
}

export function alignedHeader(line: TableLine, header: Header, tolerance: number): Header {
  if (!tolerance || header.body === undefined) return header;
  if (header.columns.length === 7 && !header.rankPositions.length) {
    const body = nearestCell(line, header.body, tolerance * 1.25);
    if (!body || !/^\d{2,3}([.,]\d+)?$/.test(body.text)) return header;
    const start = line.indexOf(body) + 1;
    const columns = header.columns.map((column, i) => ({ ...column, x: line[start + i]?.x ?? Infinity }));
    const aligned = columns.every(({ x }, i) => {
      const original = header.columns[i];
      const next = header.columns[i + 1];
      return original && x >= original.x - tolerance && Math.round(x - original.x) <= tolerance * 2 && (!next || x < next.x);
    });
    return aligned ? { ...header, body: body.x, columns } : header;
  }
  if (header.sex !== undefined || header.category === undefined || header.columns.length !== 9) return header;
  const gender = nearestCell(line, header.category, tolerance);
  const first = header.columns[0];
  if (!gender || !/^[MF]$/i.test(gender.text) || !first) return header;
  const birth = nearestCell(line, first.x, tolerance);
  if (!birth || !/^(?:19|20)\d{2}$/.test(birth.text)) return header;
  const start = line.indexOf(birth) + 1;
  const next = line[start];
  if (!next || next.x <= first.x + tolerance) return header;
  const shift = next.x - first.x;
  if (shift > tolerance * 3) return header;
  return {
    ...header,
    sex: gender.x,
    category: header.body,
    body: header.team,
    team: header.born,
    province: header.province !== undefined && header.province === header.team ? header.born : undefined,
    born: birth.x,
    rankPositions: header.rankPositions.map((x) => x + shift),
    snatchRankX: header.snatchRankX === undefined ? undefined : header.snatchRankX + shift,
    columns: header.columns.map((column) => ({ ...column, x: column.x + shift })),
  };
}

export function liftCells(line: TableLine, header: Header, tolerance: number): Map<LiftField, string> {
  const values = new Map<LiftField, string>();
  if (header.rankPositions.length) {
    line = line.filter((cell) => {
      const gap = Math.min(...header.rankPositions.map((x) => Math.abs(x - cell.x)));
      return gap > tolerance || header.columns.some((column) => Math.abs(column.x - cell.x) < gap);
    });
  }
  const first = header.columns[0];
  if (first && tolerance) {
    line = line.filter((cell) => cell.x >= first.x || !belongsToNeighbour(line, header, cell, first.x, tolerance));
  }
  const start = first && nearestCell(line, first.x, header.columns.length === 3 ? tolerance * 2 : tolerance);
  if (start && header.columns.length === 3) {
    const cells = line.slice(line.indexOf(start));
    if (cells.length >= 3 && header.columns.every((column, i) => Math.abs((cells[i]?.x ?? Infinity) - column.x) <= tolerance * 2)) {
      for (const [index, column] of header.columns.entries()) values.set(column.field, cells[index]?.text ?? '');
      return values;
    }
  }
  if (start && header.columns.length === 9) {
    const cells = line.slice(line.indexOf(start), line.indexOf(start) + header.columns.length);
    const total = header.columns[8];
    if (
      cells.length === header.columns.length &&
      (!header.rankPositions.length || cells[8] === nearestCell(line, total?.x, tolerance)) &&
      header.columns.every((col, i) => Math.abs((cells[i]?.x ?? Infinity) - col.x) <= (col.field.endsWith('Best') ? tolerance * 1.5 : tolerance))
    ) {
      for (const [index, column] of header.columns.entries()) values.set(column.field, cells[index]?.text ?? '');
      return values;
    }
  }
  for (const [index, column] of header.columns.entries()) {
    const nextX = header.columns[index + 1]?.x ?? Infinity;
    const previousX = header.columns[index - 1]?.x ?? -Infinity;
    const cell = nearestCell(
      line.filter((c) => c.x >= (previousX + column.x) / 2 && c.x < (column.x + nextX) / 2),
      column.x,
      tolerance,
    );
    if (cell) values.set(column.field, cell.text);
  }
  return values;
}
