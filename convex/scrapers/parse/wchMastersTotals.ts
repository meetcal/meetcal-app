import { IWF_SENIOR_CLASSES_2026 } from '../../lib/weightClass';
import { parseHtml } from '../lib/html';
import { normalizeWeightClass } from './standards';
import { mastersGroup, WCHM_AGES } from './wchMastersRecords';
import { GENDERS } from './wchRecords';
import { canadianChampionship, type QualifyingTotalSet } from './wchQualifyingTotals';

export const WCHM_HOME = 'https://wchm.ca/';

const EVENT = /^(20\d\d) Canadian Masters Weightlifting Championships$/i;
const TOTALS = /^Qualif(?:ying|ication) Totals(?: \(English\))?$/i;
const TITLE = /^(20\d\d) Canadian Masters (?:Nationals|(?:Weightlifting )?Championships)\s*[-–—]\s*(Men|Women)['’]s Qualifying Totals$/i;
const AGES = WCHM_AGES.filter((age) => age <= 90);

function linkTo(html: string, base: string, pattern: RegExp, year?: number): string | null {
  const links = new Set<string>();
  for (const anchor of parseHtml(html).querySelectorAll('a[href]')) {
    const label = pattern.exec(anchor.text.replace(/\s+/g, ' ').trim());
    if (!label || (year !== undefined && Number(label[1]) !== year)) continue;
    const url = new URL(anchor.getAttribute('href') ?? '', base);
    if (url.origin !== new URL(WCHM_HOME).origin || (pattern === TOTALS && !/\.pdf$/i.test(url.pathname)))
      throw new Error('wch-masters-totals: unexpected destination for the championships or qualifying totals');
    links.add(url.href);
  }
  if (links.size > 1) throw new Error('wch-masters-totals: ambiguous championships or qualifying totals links');
  return [...links][0] ?? null;
}

export const mastersChampionshipUrl = (html: string, year: number) => linkTo(html, WCHM_HOME, EVENT, year);
export const mastersTotalsUrl = (html: string, event: string) => linkTo(html, event, TOTALS);

export function parseMastersTotals(pages: readonly (readonly string[])[], year: number): QualifyingTotalSet {
  const rows: QualifyingTotalSet['rows'] = [];
  const genders = new Set<string>();
  for (const page of pages) {
    const lines = page.map((line) => line.trim().replace(/\s+/g, ' ')).filter(Boolean);
    const heading = TITLE.exec(lines[0] ?? '');
    const gender = GENDERS.find((g) => g.toLowerCase() === heading?.[2]?.toLowerCase());
    if (!gender || Number(heading?.[1]) !== year || genders.has(gender)) throw new Error(`wch-masters-totals: expected one ${year} page for each gender`);
    genders.add(gender);
    const groups = (lines[1] ?? '').split(' ');
    const expected = AGES.map((age) => `${gender[0]}${age}${age === 90 ? '+' : ''}`);
    if (groups.join(' ') !== ['CAT', ...expected].join(' ')) throw new Error(`wch-masters-totals: unexpected age groups for ${gender}`);
    const classes = IWF_SENIOR_CLASSES_2026[gender];
    for (const [index, label] of classes.entries()) {
      const [name, ...cells] = (lines[index + 2] ?? '').split(' ');
      const weightClass = normalizeWeightClass(name ?? '');
      if (name !== label || !weightClass || cells.length !== expected.length) throw new Error(`wch-masters-totals: incomplete ${gender} ${label}kg grid`);
      for (const [at, value] of cells.entries()) {
        const group = mastersGroup((expected[at] ?? '').replace('+', ''));
        if (!group || !/^[1-9]\d{0,2}$/.test(value)) throw new Error(`wch-masters-totals: invalid total for ${gender} ${label}kg`);
        rows.push({ ...group, weightClass, qualifyingTotal: Number(value) });
      }
    }
    if (/^\+?\d/.test(lines[classes.length + 2] ?? '')) throw new Error(`wch-masters-totals: unexpected extra ${gender} row`);
  }
  if (genders.size !== GENDERS.length) throw new Error('wch-masters-totals: missing page');
  return canadianChampionship(year, 'Masters', rows);
}
