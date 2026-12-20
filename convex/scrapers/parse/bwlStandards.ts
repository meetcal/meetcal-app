import { isRecord, itemAt, kindOf, last } from '../../lib/json';
import { normalizeWeightClass } from './standards';

export const BWL_STANDARDS_MEDIA_API =
  'https://britishweightlifting.org/wp-json/wp/v2/media?search=minimum-qualification-standards&mime_type=application/pdf&orderby=date&order=desc&per_page=20&_fields=date,source_url,title';

export type BwlStandard = { ageCategory: string; gender: string; weightClass: string; standardA: number; standardB?: number };

type Column = { ageCategory: string; slot: 'standardA' | 'standardB' };

const COLUMNS: readonly Column[] = [
  { ageCategory: 'Senior', slot: 'standardA' },
  { ageCategory: 'Senior', slot: 'standardB' },
  { ageCategory: 'U23', slot: 'standardA' },
  { ageCategory: 'U20', slot: 'standardA' },
  { ageCategory: 'U19', slot: 'standardA' },
  { ageCategory: 'U18', slot: 'standardA' },
  { ageCategory: 'U17', slot: 'standardA' },
  { ageCategory: 'U16', slot: 'standardA' },
  { ageCategory: 'U15', slot: 'standardA' },
];

const AGE_GROUP_HEADER = ['23', '20', '19', '18', '17', '16', '15'];

const CLASSES_OF: Record<'Women' | 'Men', ReadonlySet<string>> = {
  Women: new Set(['45', '49', '53', '57', '61', '69', '77', '77+', '86', '86+']),
  Men: new Set(['56', '60', '65', '70', '75', '85', '95', '95+', '110', '110+']),
};

type Media = { date: string; url: string; label: string };

function mediaItem(value: unknown): Media | null {
  if (!isRecord(value) || typeof value.source_url !== 'string') return null;
  const title = isRecord(value.title) && typeof value.title.rendered === 'string' ? value.title.rendered : '';
  const file = value.source_url.split('/').pop() ?? '';
  return { date: typeof value.date === 'string' ? value.date : '', url: value.source_url, label: `${title} ${file}`.toLowerCase().replace(/[\s_]+/g, '-') };
}

const yearOf = (label: string): number | null => {
  const match = /(?<!\d)(20\d{2})(?!\d)/.exec(label);
  return match ? Number(match[1]) : null;
};

export function latestStandardsPdf(payload: unknown): string | null {
  if (!Array.isArray(payload)) throw new Error(`bwl-standards: the WordPress media API answered ${kindOf(payload)}, not a list`);
  const candidates = payload
    .map(mediaItem)
    .filter((item): item is Media => item !== null && /\.pdf$/i.test(item.url) && item.label.includes('minimum-qualification-standards') && !item.label.includes('para'))
    .map((item) => ({ ...item, year: yearOf(item.label) }))
    .filter((item): item is Media & { year: number } => item.year !== null)
    .sort((a, b) => b.year - a.year || b.date.localeCompare(a.date));
  return candidates[0]?.url ?? null;
}

const CELL = /^(?:\d+|-)$/;
const CLASS = /^\d+\+?$/;

type Row = { weightClass: string; cells: (number | null)[] };

function tableRow(line: string): Row | null {
  const [first = '', ...cells] = line.trim().split(/\s+/);
  if (!CLASS.test(first) || cells.length === 0 || !cells.every((cell) => CELL.test(cell))) return null;
  if (cells.length !== COLUMNS.length) throw new Error(`bwl-standards: row ${JSON.stringify(line)} has ${cells.length} cells, not ${COLUMNS.length}`);
  return { weightClass: first, cells: cells.map((cell) => (cell === '-' ? null : Number(cell))) };
}

function checkHeader(lines: readonly string[]): void {
  const at = lines.findIndex((line) => /\bSeniors\s+Seniors\s+u23s\b/i.test(line));
  if (at < 0 || !lines.slice(0, at).some((line) => /\bWorld\s+European\s+European\b/i.test(line))) {
    throw new Error('bwl-standards: the PDF has no World Seniors, European Seniors, European u23s column header (layout changed?)');
  }
  const ages = [...itemAt(lines, at).matchAll(/\bu(\d{2})s?\b/gi)].map((match) => match[1] ?? '');
  if (ages.join(',') !== AGE_GROUP_HEADER.join(',')) {
    throw new Error(`bwl-standards: the PDF's age columns read ${JSON.stringify(ages)}, not u23s, u20, u19, u18, u17, u16, u15 (layout changed?)`);
  }
}

const classOrder = (weightClass: string) => Number(weightClass.replace('+', '')) + (weightClass.endsWith('+') ? 0.5 : 0);

function blocksOf(rows: readonly Row[]): Row[][] {
  const blocks: Row[][] = [];
  let previous = Infinity;
  for (const row of rows) {
    const order = classOrder(row.weightClass);
    if (order <= previous) blocks.push([]);
    last(blocks).push(row);
    previous = order;
  }
  return blocks;
}

function genderOf(block: readonly Row[]): 'Women' | 'Men' {
  for (const gender of ['Women', 'Men'] as const) if (block.every((row) => CLASSES_OF[gender].has(row.weightClass))) return gender;
  throw new Error(`bwl-standards: the block of classes ${block.map((row) => row.weightClass).join(', ')} is neither the women's nor the men's classes`);
}

function standardsOf(row: Row, gender: string): BwlStandard[] {
  const weightClass = normalizeWeightClass(row.weightClass);
  if (weightClass === null) throw new Error(`bwl-standards: unreadable class ${JSON.stringify(row.weightClass)}`);
  const byAge = new Map<string, Partial<BwlStandard>>();
  row.cells.forEach((value, index) => {
    const column = COLUMNS[index];
    if (value === null || column === undefined) return;
    const standard = byAge.get(column.ageCategory) ?? {};
    standard[column.slot] = value;
    byAge.set(column.ageCategory, standard);
  });
  return [...byAge].map(([ageCategory, { standardA, standardB }]) => {
    if (standardA === undefined) throw new Error(`bwl-standards: ${gender} ${weightClass} has a European Seniors standard but no World Seniors one`);
    return { ageCategory, gender, weightClass, standardA, ...(standardB === undefined ? {} : { standardB }) };
  });
}

export function parseBwlStandards(pages: readonly (readonly string[])[]): BwlStandard[] {
  const lines = pages.flat();
  const rows = lines.map(tableRow).filter((row): row is Row => row !== null);
  if (rows.length === 0) throw new Error('bwl-standards: no class rows in the PDF');
  checkHeader(lines);
  const blocks = blocksOf(rows);
  const genders = blocks.map(genderOf);
  if (blocks.length !== 2 || new Set(genders).size !== 2) {
    throw new Error(`bwl-standards: expected a women's and a men's block of classes, read ${genders.join(', ')}`);
  }
  return blocks.flatMap((block, index) => block.flatMap((row) => standardsOf(row, itemAt(genders, index))));
}
