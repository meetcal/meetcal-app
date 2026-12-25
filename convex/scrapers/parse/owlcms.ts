import { genderOfWord } from '../../lib/gender';
import { normalizeName } from '../../lib/names';
import { isPlausibleResult } from '../../lib/plausible';
import { canadianRegion } from '../../lib/wsoSources';
import { agreedWchWeight, clearConflictingAffiliations, contradictsWchBest, meetTitleKey, sharedAffiliation, wchFullName, wchPerformanceGroups, withoutWchNotes } from '../../lib/wch';
import {
  alignedHeader,
  belongsToNeighbour,
  isNameHeader,
  headerAt,
  pdfCells,
  liftCells,
  nearestCell,
  snatchRank,
  PDF_COLUMN_TOLERANCE,
  type Header,
} from './wchColumns';
import { documentDay, printedYear, seasonDate } from './wchDates';
import { resultPages } from './wchPages';
import { performance, weight, type Performance } from './wchPerformance';
import type { Cell } from '../../lib/xlsx';
import type { PdfLine } from '../lib/pdf';
import { squash } from '../../lib/normalize';

export type TableCell = { text: string; x: number; end?: number };
export type TableLine = readonly TableCell[];

export type OwlcmsResult = Performance & {
  name: string;
  category: string;
  bodyWeight: number | null;
  team: string | null;
  province?: string;
  affiliationConflict?: true;
  born: number | null;
  snatchRank?: number;
};

export type OwlcmsResults = { title: string | null; date: string | null; results: OwlcmsResult[] };

const XLSX_COLUMN_WIDTH = 100;
const CATEGORY = /^(?:(SENIOR|SR|JUNIOR|JR|JN|J|OPEN|MASTERS|Y|YOUTH|YTH|YT|JUVI|JV|U1[01234567]|U2[03]|[A-Z]{2,5}(?:-[A-Z]{2,5})+|OWG)\s+)?([MFW])\s*(>?\d{2,3}\+?)$/i;
const MASTERS_CATEGORY = /^([MFW])([3-9]\d\+?)\s*(>?\d{2,3}\+?)$/i;
const BIRTH = /^(\d{4})(?:-\d{2}-\d{2})?$|^\d{1,2}\/\d{1,2}\/(\d{4})$/;
const CLOCK_TIME = /(?:^|\D)\d{1,2}(?::|\s*h\s*)\d{2}/i;
const SESSION_DATE = /(\d{1,4}[-/]\d{1,2}[-/]\d{1,4})(?:T|\s+)\d{1,2}(?::|\s*h\s*)\d{2}/i;
const SESSION_LABEL = /\b(?:start time|weigh[- ]in time|session|heure (?:de|du)|d[ée]but|pes[ée]e)\b/i;
const TITLE_LABEL = /^(?:name|nom|comp[ée]tition)\s*:$/i;
const DATE_LABEL = /^date\s*:$/i;
const PRINT_METADATA = /\b(?:print(?:ed|ing)?|(?:imprim|gener|modifi|publi|cre|export|telecharg|revis)ee?s?|impression|generated|as of|updated|produced|created|creation|export(?:ed|ation)?|upload(?:ed)?|modified|modification|published|publication|mise a jour|saved|revised|version|copyright)\b/;
const hasPrintMetadata = (text: string) => PRINT_METADATA.test(meetTitleKey(text));
const PRINTED_AT = /\.(?:xlsx?|pdf)|\b(?:owlcms\s+\d+|page|[a-z]+:\/\/)\b/i;
const HEADER_LINES = 30;

const pdfTableLines = (pages: readonly (readonly PdfLine[])[]): TableLine[] => pages.flatMap((page) => page.map((line) => line.runs.flatMap(pdfCells)));

const xlsxTableLines = (rows: readonly (readonly Cell[])[]): TableLine[] =>
  rows.map((row) =>
    row.flatMap((cell, index) => {
      const text = String(cell).trim();
      return text === '' ? [] : [{ text, x: index * XLSX_COLUMN_WIDTH }];
    }),
  );

export function categoryLabel(category: string): string | null {
  if (CLASS_ONLY.test(category) || category === 'Unclassified') return category;
  if (/^[MFW]$/i.test(category)) return `Open ${genderWord(category)}`;
  const juniors = /^(U1[0-7]|JR|YTH) ([MFW]) >0$/i.exec(category);
  if (juniors) return groupWord(juniors[1]) + ' ' + genderWord(juniors[2] ?? '');
  const ageOnly = /^A([MFW])([3-9][05])$/i.exec(category);
  if (ageOnly) return mastersLabel(ageOnly[2], ageOnly[1]);
  const masters = MASTERS_CATEGORY.exec(category.trim());
  if (masters) {
    return `${mastersLabel(masters[2], masters[1])} ${classLabel(masters[3] ?? '')}`;
  }
  const match = CATEGORY.exec(category.trim());
  if (!match) return null;
  return `${groupWord(match[1])} ${genderWord(match[2] ?? '')} ${classLabel(match[3] ?? '')}`;
}

function mastersLabel(age: string | undefined, sex: string | undefined): string {
  const band = age?.endsWith('+') ? age : `${Number(age)}-${Number(age) + 4}`;
  return `Masters (${band}) ${genderWord(sex ?? '')}`;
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
    case 'SENIOR':
    case 'SR':
      return 'Senior';
    case 'MASTERS':
      return 'Masters';
    case 'JUNIOR':
    case 'JR':
    case 'JN':
    case 'J':
    case 'U20':
      return 'Junior';
    case 'U23':
      return 'Under 23';
    case 'Y':
    case 'YOUTH':
    case 'YTH':
    case 'YT':
    case 'U17':
      return 'Under 17';
    case 'JUVI':
    case 'JV':
    case 'U15':
      return 'Under 15';
    case 'U12':
      return 'Under 12';
    case 'U14':
      return 'Under 14';
    case 'U16':
      return 'Under 16';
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

const CLASS_NUMBER = /^([+>]?\d{2,3}\+?)\s*(?:kg)?\s*(JR|SR|YTH|YOUTH|JUNIOR|SENIOR|J)?$/i;
const WRITTEN_DIVISION = /^(Youth(?:\/Junior)?|Junior|Senior|Open|Masters?) (Female|Male)\s*(\+?\d{2,3}\+?)\s*(?:kg)?(?:\s*\((\d{2})(\+|[-–]\d{2})\))?$/i;
const MASTERS_SUFFIX = /^(\+?\d{2,3}\+?)(?:\s*kg\s*masters?|M)(?:\s*\(?(\d{2})(\+|[-–]\d{2})\)?)?$/i;
const MASTERS_PREFIX = /^M\s*(\d{2,3}\+?)\s*\((\d{2})(\+|[-–]\d{2})\)$/i;
const SHORT_GROUP = /^([JS])([MF])\s*(\d{2,3}\+?)\s*(?:kg)?$/i;
const CLASS_ONLY = /^(\d{2,3}\+?)kg$/;
const GROUP_MARK = /\s*(?:\([A-Z0-9]\)|\(\d+(?:[.,]\d+)?\)|\sGR\d+)$/i;
const RESULT_NOTE = /(?:^GUEST\s+|\s+GUEST$|^\*+|\*+$|\s+\[[A-Z]\]$)/g;
const LEADING_LOT = /^(?:\d+\s+)+/;

type Section = { sex: string; age: string; category: string };

function sexOf(text: string): string {
  const token = text.trim().toLowerCase();
  if (token === 'females' || token === 'femmes' || token === 'femme') return 'F';
  if (token === 'h' || token === 'males' || token === 'hommes' || token === 'homme') return 'M';
  const gender = genderOfWord(token, 'registration');
  return gender === 'Men' ? 'M' : gender === 'Women' ? 'F' : '';
}

function mastersDivision(sex: string, weight: string, start?: string, end?: string): string | null {
  if (!start && !end) return ['Masters', sex, weight].join(' ');
  if (!start || !end || (end !== '+' && Number(end.slice(1)) !== Number(start) + 4)) return null;
  return [sex + start + (end === '+' ? '+' : ''), weight].join(' ');
}

function division(text: string, sex: string, age: string): string | null {
  text = squash(text).replace(/^Junnior/i, 'Junior').replace(/kg\+/i, '+kg');
  const written = WRITTEN_DIVISION.exec(text);
  if (written) {
    const gender = sexOf(written[2] ?? '');
    if (!gender || (sex && gender !== sex)) return null;
    const group = written[1]?.split('/')[0] ?? '';
    const bodyClass = (written[3] ?? '').replace(/^\+(\d+)$/, '$1+');
    if (/^masters?$/i.test(group)) return mastersDivision(gender, bodyClass, written[4], written[5]);
    return [group, gender, bodyClass].join(' ');
  }
  const markedSex = /^(\d{2,3}\+?) ([MF])$/i.exec(text);
  if (markedSex && markedSex[2]?.toUpperCase() === sex) return [age, sex, markedSex[1]].filter(Boolean).join(' ');
  const masters = MASTERS_SUFFIX.exec(text) ?? MASTERS_PREFIX.exec(text);
  if (sex && masters?.[1]) return mastersDivision(sex, masters[1].replace(/^\+(\d+)$/, '$1+'), masters[2], masters[3]);
  const explicit = /^(Female|Male)\s+(?=\d)/i.exec(text);
  if (explicit) {
    const stated = sexOf(explicit[1] ?? '');
    if (sex && stated !== sex) return null;
    sex = stated;
    text = text.slice(explicit[0].length);
  }
  text = text.replace(/\bYouth\/Junior$/i, 'Youth');
  const prefix = /^(junior|senior)\//i.exec(text.trim())?.[1];
  const raw = text
    .trim()
    .replace(/^RS[0-9+-]+ ([MF]) >0$/i, '$1')
    .replace(/^(?:junior|senior)\//i, '')
    .replace(/\s*kg$/i, '')
    .replace(/^([MFW]\d{2}\+?)\s+[mf]?(?=\d)/i, '$1 ')
    .replace(/^(U1[0-7]) YTH\s+/i, '$1 ')
    .replace(/^(?:MINI|FDJQ|LC|C\/U|BEN|CAD)\s+/i, '')
    .replace(/^([MFW])2\d\s+(?=\d)/i, '$1 ')
    .replace(/^H(?=\d{2} )/i, 'M')
    .replace(/^-(?=\d)/, '')
    .replace(/\.0+$/, '');
  if (age === 'Masters' && /^[MWF][3-9][05]$/i.test(raw)) return 'A' + raw;
  if (/^(U1[0-7]|JR|YTH) [MFW] >0$/i.test(raw) || /^[MF]$/i.test(raw) || CATEGORY.test(raw) || MASTERS_CATEGORY.test(raw) || /^A[MFW][3-9][05]$/i.test(raw)) return raw;
  if (!raw && sex) return sex;
  const short = SHORT_GROUP.exec(raw);
  if (short) return `${short[1]?.toUpperCase() === 'J' ? 'JR' : 'SR'} ${short[2]} ${short[3]}`;
  const compact = /^(Y|[JS]R?)\s*(\d{2,3}\+?)$/i.exec(raw);
  if (compact?.[2]) {
    if (!sex) return classLabel(compact[2]);
    return [/^s/i.test(compact[1] ?? '') ? 'SR' : compact[1], sex, compact[2]].join(' ');
  }
  const numeric = CLASS_NUMBER.exec(raw);
  if (!numeric?.[1]) return null;
  const value = numeric[1].replace(/^\+(\d+)$/, '$1+');
  if (!sex) return classLabel(value);
  return [numeric[2] ?? prefix ?? age, sex, value].filter(Boolean).join(' ');
}

function sectionOf(line: TableLine, section: Section): Section {
  const label = line.map((c) => c.text).join(' ');
  const classMarker = line[0]?.text ?? '';
  if (/^(?:clubs|results by club)$/i.test(label)) return { sex: '', age: '', category: '' };
  if (line.length === 1 && /^[+>]?\d{2,3}\+?$/.test(classMarker)) return { ...section, category: classMarker };
  if (/^[+>]?\d{2,3}\+?\s*kg$/i.test(classMarker)) return { ...section, category: classMarker };
  if (line.length > 4 && !/^session\b/i.test(label)) return section;
  if (/\bQ-masters\b/i.test(label)) return { ...section, age: 'Masters', category: classMarker };
  const age = /^(juniors?|seniors?)$/i.test(label) ? (/^j/i.test(label) ? 'JR' : 'SR') : section.age;
  const sexes = new Set([...label.matchAll(/\b(female|male|women|men|femmes|hommes)\b/gi)].map((m) => sexOf(m[0])));
  const sex = sexes.size > 1 ? '' : [...sexes][0] || sexOf(label) || section.sex;
  const category = line.find((cell) => CATEGORY.test(cell.text) || MASTERS_CATEGORY.test(cell.text) || /^A[MFW][3-9][05]$/i.test(cell.text))?.text;
  return { sex, age, category: category ?? (sex === section.sex ? section.category : '') };
}

const ROW_GROUP = /^(juniors?|seniors?|[js]r\.?|open|youth|juvenile|masters?)$/i;
const JOINED_GENDER = /^(female|male)\s+/i;

function rowDivision(line: TableLine, header: Header, tolerance: number, section: Section): Section {
  const beforeClass = line.filter((cell) => cell.x < (header.category ?? header.body ?? header.team ?? header.nameX));
  const gender = nearestCell(line, header.sex, tolerance);
  const explicit = gender?.text.split(/\s/)[0];
  const sexCell = beforeClass.find((cell) => sexOf(cell.text) || JOINED_GENDER.test(cell.text));
  const marker = sexCell?.text.split(/\s/)[0];
  const group = beforeClass.find((cell) => cell.x < header.nameX && ROW_GROUP.test(cell.text))?.text;
  const age = group && /^(?:junior|senior|[js]r|youth|juvenile)/i.test(group) ? group.replace(/(?:s|\.)$/i, '').replace(/^juvenile$/i, 'JUVI') : section.age;
  return { ...section, age, sex: sexOf(explicit ?? '') || sexOf(marker ?? '') || section.sex };
}

function acrossNameColumns(cell: TableCell, { names, firstNameX }: Header): TableCell[] {
  if (names !== 'lastFirst' || firstNameX === undefined || cell.end === undefined || cell.x >= firstNameX || cell.end <= firstNameX) return [cell];
  const width = (cell.end - cell.x) / cell.text.length;
  const starts = [...cell.text.matchAll(/\s(?=\S)/g)].map(({ index }) => index + 1);
  const [first, ...others] = starts;
  if (first === undefined) return [cell];
  const distance = (start: number) => Math.abs(cell.x + start * width - firstNameX);
  const split = others.reduce((best, start) => (distance(start) < distance(best) ? start : best), first);
  return [
    { text: cell.text.slice(0, split).trim(), x: cell.x },
    { text: cell.text.slice(split), x: firstNameX },
  ];
}

function nameOf(line: TableLine, header: Header, tolerance: number): string | null {
  const end = Math.min(
    ...[header.category, header.sex, header.team, header.body, header.born, header.columns[0]?.x].filter((x): x is number => x !== undefined && x > header.nameX),
  );
  const nearby = nearestCell(line, end, tolerance * 1.5);
  const limit = nearby?.x ?? (end === header.team ? end - tolerance * 2 : end);
  const start = Math.max(
    (header.beforeName ?? -Infinity) - tolerance,
    ...[header.category, header.sex].filter((x): x is number => x !== undefined && x < header.nameX).map((x) => nearestCell(line, x, tolerance)?.x ?? x),
  );
  const before = line.filter((c) => c.x > start && c.x < limit && !(c.x < header.nameX && /^[CYJS]$/i.test(c.text)) && /\p{L}/u.test(c.text) && !/^[MWF]\d{2}\+?$/i.test(c.text));
  const cells = before.filter((cell) => !sexOf(cell.text) && !(cell.x < header.nameX && ROW_GROUP.test(cell.text)));
  const parts = cells.length === 1 ? cells.flatMap((cell) => acrossNameColumns(cell, header)) : cells;
  const names = parts
    .map((cell) =>
      withoutWchNotes(cell.text)
        .replace(JOINED_GENDER, '')
        .replace(LEADING_LOT, '')
        .replace(GROUP_MARK, '')
        .replace(RESULT_NOTE, '')
        .replace(/^\(\s*GL\)\s*/i, '')
        .trim(),
    )
    .filter(Boolean);
  if (names.length === 4 && /^[À-ÿ]$/u.test(names[1] ?? '') && /^\p{Ll}/u.test(names[2] ?? '')) names.splice(0, 3, names.slice(0, 3).join(''));
  if (!names.length) return null;
  if (header.names === 'full') {
    return wchFullName(names.join(' '));
  }
  if (names.length < 2) return null;
  if (header.names === 'lastFirst') {
    const boundary = (header.nameX + (header.firstNameX ?? header.nameX)) / 2;
    const split = parts.length === names.length ? parts.findIndex((part) => part.x >= boundary) : 1;
    names.push(...names.splice(0, Math.max(1, split)));
  }
  return squash(names.join(' '));
}

function categoryAt(line: TableLine, header: Header, tolerance: number): string | undefined {
  const { category, body } = header;
  if (category === undefined) return undefined;
  if (body !== undefined && body > category) {
    const at = line.findIndex((c) => Math.abs(c.x - category) <= tolerance && /^[MFW](?:(?:[3-9][05]|21)\+?)?$/i.test(c.text));
    const group = line[at];
    const weightClass = line[at + 1];
    const weighed = line[at + 2];
    if (
      group &&
      weightClass &&
      weighed &&
      weightClass.x < body &&
      CLASS_NUMBER.test(weightClass.text) &&
      Math.abs(weighed.x - body) <= tolerance &&
      weight(weighed.text) !== null
    ) {
      return group.text + ' ' + weightClass.text;
    }
  }
  const cell = nearestCell(line, category, tolerance);
  return cell && !belongsToNeighbour(line, header, cell, category, tolerance) ? cell.text : undefined;
}

function weighIn(line: TableLine, header: Header, tolerance: number): number | null {
  const { body, team } = header;
  if (body === undefined) return null;
  const cell = nearestCell(line, body, tolerance);
  if (!cell) return null;
  const measured = weight(cell.text);
  if (measured !== null) return belongsToNeighbour(line, header, cell, body, tolerance) ? null : measured;
  if (!tolerance || team === undefined || team <= body) return null;
  const joined = /^(\d{2,3}(?:[.,]\d+)?)\s+(?:\d+\s*)?\p{L}/u.exec(cell.text);
  if (joined) return weight(joined[1] ?? '');
  const nearby = line.filter((c) => c.x < cell.x && body - c.x <= tolerance && /^\d{2,3}[.,]\d+$/.test(c.text));
  const [candidate] = nearby;
  return nearby.length === 1 && candidate && !belongsToNeighbour(line, header, candidate, body, tolerance) ? weight(candidate.text) : null;
}

function columnText(line: TableLine, header: Header, column: number | undefined, tolerance: number): string {
  if (column === undefined) return '';
  const cell = nearestCell(line, column, tolerance * 2);
  return cell && !belongsToNeighbour(line, header, cell, column, tolerance * 2) ? cell.text : '';
}

function rowAt(line: TableLine, header: Header, tolerance: number, section: Section): OwlcmsResult | null {
  if (line.length < 5 && (line.length !== 4 || header.columns.length !== 3 || header.names !== 'full')) return null;
  header = alignedHeader(line, header, tolerance);
  const { sex, age } = rowDivision(line, header, tolerance, section);
  const raw = categoryAt(line, header, tolerance) ?? section.category;
  const category = !raw && !sex && header.category === undefined && (header.body !== undefined || header.columns.length === 3) ? 'Unclassified' : division(raw, sex, age);
  if (category === null || categoryLabel(category) === null) return null;
  const name = nameOf(line, header, tolerance);
  if (!name || /\d/.test(name) || !/\p{L}.*\s.*\p{L}/u.test(name)) return null;
  const pounds = header.pounds && line.some((cell) => /^lbs$/i.test(cell.text));
  const cells = liftCells(line, header, tolerance);
  const result = performance(cells, header.unsigned, pounds);
  if (!result) return null;
  const bodyWeight = weighIn(line, header, tolerance);
  const birth = BIRTH.exec(columnText(line, header, header.born, tolerance));
  const born = birth === null ? null : Number(birth[1] ?? birth[2]);
  const team = columnText(line, header, header.team, tolerance);
  const province = canadianRegion(columnText(line, header, header.province, tolerance));
  const place = result.cj1 === null && cells.get('cj1') ? null : snatchRank(line, header, tolerance);
  return {
    name,
    category,
    bodyWeight: bodyWeight && bodyWeight > 0 ? bodyWeight : null,
    team: /\p{L}/u.test(team) ? team : null,
    ...(province ? { province } : {}),
    born,
    ...(place ? { snatchRank: place } : {}),
    ...result,
  };
}

function headerDay(lines: readonly TableLine[], listingYear: number | null): string | null {
  const headings: string[] = [];
  for (const line of lines.slice(0, HEADER_LINES)) {
    if (isNameHeader(line) || line.length >= 9) break;
    const text = line.map((c) => c.text).join(' ');
    if (!PRINTED_AT.test(text) && !hasPrintMetadata(text) && !CLOCK_TIME.test(text)) headings.push(text);
  }
  const heading = headings.join(' ');
  const year = printedYear(heading, listingYear);
  for (const text of headings) {
    const day = seasonDate(text, heading) ?? documentDay(text, year);
    if (day !== null) return day;
  }
  return null;
}

function meetFacts(lines: readonly TableLine[], listingYear: number | null): Pick<OwlcmsResults, 'title' | 'date'> {
  let title: string | null = null;
  let labelledDate: string | null = null;
  let lastSession: string | null = null;
  for (const line of lines) {
    const text = line.map((cell) => cell.text).join(' ');
    const sessionLine = SESSION_LABEL.test(text) && !PRINTED_AT.test(text) && !hasPrintMetadata(text);
    for (const [index, cell] of line.entries()) {
      const next = line[index + 1]?.text ?? null;
      if (title === null && TITLE_LABEL.test(cell.text) && next !== null && !next.endsWith(':')) title = next;
      if (labelledDate === null && DATE_LABEL.test(cell.text) && next !== null && !PRINTED_AT.test(next) && !hasPrintMetadata(text)) {
        labelledDate = documentDay(next, listingYear, true);
      }
      if (!sessionLine) continue;
      const hit = SESSION_DATE.exec(cell.text);
      if (!hit || (hit.index !== 0 && !SESSION_LABEL.test(cell.text))) continue;
      const session = documentDay(hit[1] ?? '', listingYear);
      if (session !== null && (lastSession === null || session > lastSession)) lastSession = session;
    }
  }
  const year = listingYear ?? printedYear(title ?? '', null);
  const staleSchedule = year !== null && labelledDate?.startsWith(String(year)) && !lastSession?.startsWith(String(year));
  const date = staleSchedule ? labelledDate : (lastSession ?? labelledDate ?? headerDay(lines, listingYear));
  return { title: title ?? lines.find((line) => line.length > 0)?.[0]?.text ?? null, date };
}

const ATTEMPT_FIELDS = ['snatch1', 'snatch2', 'snatch3', 'cj1', 'cj2', 'cj3'] as const;

const affiliationOf = (row: OwlcmsResult) => ({ wchProvince: row.province, wchBirthYear: row.born, wchAffiliationConflict: row.affiliationConflict });

function reconcileAffiliations(group: OwlcmsResult[]) {
  const { province, born } = sharedAffiliation(group.map(affiliationOf));
  for (const row of group) {
    if (province) row.province = province;
    else delete row.province;
    row.born = born ?? null;
  }
}

function completeRows(rows: OwlcmsResult[]): OwlcmsResult[] {
  clearConflictingAffiliations(rows, affiliationOf, (row) => {
    row.affiliationConflict = true;
    delete row.province;
    row.born = null;
  });
  const label = (row: OwlcmsResult) => categoryLabel(row.category);
  for (const group of wchPerformanceGroups(rows, label, true)) {
    const first = group[0];
    if (group.length < 2 || !first || (!first.snatchBest && !first.cjBest)) continue;
    const [left, right, other] = new Set(group.map((row) => row.bodyWeight).filter((value) => value !== null));
    if (left === undefined || other !== undefined) continue;
    const precise = right === undefined ? left : agreedWchWeight(left, right);
    if (precise !== null) for (const row of group) row.bodyWeight = precise;
  }
  for (const group of wchPerformanceGroups(rows, label)) {
    const first = group[0];
    if (!first || group.length < 2) continue;
    reconcileAffiliations(group);
    const merged = { ...first };
    for (const field of ATTEMPT_FIELDS) {
      const seen = new Set(group.map((row) => row[field]).filter((value) => value !== null));
      merged[field] = seen.size === 1 ? ([...seen][0] ?? null) : null;
    }
    if (
      isPlausibleResult(merged) &&
      !contradictsWchBest(merged.snatchBest, [merged.snatch1, merged.snatch2, merged.snatch3]) &&
      !contradictsWchBest(merged.cjBest, [merged.cj1, merged.cj2, merged.cj3])
    ) {
      for (const row of group) for (const field of ATTEMPT_FIELDS) row[field] = merged[field];
    }
  }
  const byCategory = new Map<string, OwlcmsResult>();
  for (const row of rows) {
    const key = JSON.stringify([normalizeName(row.name), row.category.toUpperCase()]);
    if (!byCategory.has(key)) byCategory.set(key, row);
  }
  return [...byCategory.values()];
}

const RANKED_LIFTS = ['snatch1', 'snatch2', 'snatch3', 'snatchBest', null, 'cj1', 'cj2', 'cj3', 'cjBest', null, 'total', null] as const;

function mastersRow(line: TableLine): OwlcmsResult | null {
  const team = line.findIndex((c) => /^CAN(?:\/PAN)?$/.test(c.text));
  if (team < 5 || !/^\d+$/.test(line[0]?.text ?? '')) return null;
  const category = line
    .slice(3, team - 1)
    .map((c) => c.text)
    .join(' ');
  if (!MASTERS_CATEGORY.test(category)) return null;
  const name = [line[2]?.text, line[1]?.text].join(' ');
  if (!/^\p{L}[^\d]+$/u.test(name)) return null;
  const cells = line.slice(-RANKED_LIFTS.length);
  if (line.length - cells.length <= team) return null;
  const result = performance(new Map(RANKED_LIFTS.flatMap((field, i) => (field ? [[field, cells[i]?.text ?? ''] as const] : []))));
  if (!result) return null;
  return { name, category, bodyWeight: weight(line[team - 1]?.text ?? ''), team: line[team]?.text ?? null, born: null, ...result };
}

function assignProvincialTeams(teams: OwlcmsResult[]) {
  const recognized = teams.flatMap((row) => {
    const label = (row.team ?? '').replace(/^([A-Z]{2})-[AB]$/, '$1').replace(/^([A-Z])-([A-Z])$/, '$1$2').replace(/\.$/, '');
    const province = canadianRegion(label);
    return province ? [{ row, province }] : [];
  });
  const distinct = new Set(recognized.map(({ province }) => province)).size;
  const provinceOnly = distinct >= 2 && recognized.length === teams.length;
  const withGuests = distinct >= 3 && recognized.length > teams.length / 2;
  if (provinceOnly || withGuests) for (const { row, province } of recognized) row.province = province;
}

function readResults(lines: readonly TableLine[], tolerance: number, names?: Header['names'], signedAttempts = false): OwlcmsResult[] {
  const results: OwlcmsResult[] = [];
  const teams: OwlcmsResult[] = [];
  let header: Header | null = null;
  let rankedMasters = false;
  let section: Section = { sex: '', age: '', category: '' };
  for (const [index, line] of lines.entries()) {
    if (isNameHeader(line)) {
      rankedMasters = false;
      const found = headerAt(lines, index);
      if (found && names) found.names = names;
      if (found && signedAttempts) found.unsigned = false;
      if (found || !isNameHeader(lines[index - 1] ?? [])) header = found;
      continue;
    }
    section = sectionOf(line, section);
    if (header === null && /^cat\. b\.w\. team (?:birth date )?snatch clean&jerk total$/i.test(line.map((c) => c.text).join(' '))) rankedMasters = true;
    const result = header ? rowAt(line, header, tolerance, section) : rankedMasters ? mastersRow(line) : null;
    if (result) results.push(result);
    if (result?.team && header?.teamColumn && header.province === undefined) teams.push(result);
  }
  assignProvincialTeams(teams);
  return results;
}

export function owlcmsResults(lines: readonly TableLine[], tolerance: number, listingYear: number | null = null, names?: Header['names'], signedAttempts = false): OwlcmsResults {
  return { ...meetFacts(lines, listingYear), results: completeRows(readResults(lines, tolerance, names, signedAttempts)) };
}

export const owlcmsPdfResults = (pages: readonly (readonly PdfLine[])[], listingYear: number | null = null, names?: Header['names'], signedAttempts = false): OwlcmsResults =>
  owlcmsResults(pdfTableLines(resultPages(pages)), PDF_COLUMN_TOLERANCE, listingYear, names, signedAttempts);

export function owlcmsXlsxResults(sheets: readonly { name: string; rows: readonly (readonly Cell[])[] }[], listingYear: number | null = null): OwlcmsResults {
  const hasResults = sheets.some((sheet) => /^((wo)?men'?s? )?results?$/i.test(sheet.name));
  const pages = sheets.filter((sheet) => !hasResults || !/\b(?:robi|total score)\b/i.test(sheet.name)).map((sheet) => xlsxTableLines(sheet.rows));
  return { ...meetFacts(pages.flat(), listingYear), results: completeRows(pages.flatMap((lines) => readResults(lines, 0))) };
}
