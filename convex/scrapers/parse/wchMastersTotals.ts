import { IWF_SENIOR_CLASSES_2026 } from '../../lib/weightClass';
import { parseHtml } from '../lib/html';
import { normalizeWeightClass } from './standards';
import { yearOf } from './wchDates';
import { upcomingWchmCompetitions, WCHM_HOME } from './wchmHome';
import { mastersGroup, WCHM_AGES } from './wchMastersRecords';
import { GENDERS } from './wchRecords';
import { canadianChampionship, type QualifyingTotalSet } from './wchQualifyingTotals';
import { squash } from '../../lib/normalize';

const CHAMPIONSHIPS = /^(?:20\d\d )?Canadian Masters Weightlifting Championships$/i;
const TOTALS = /^Qualif(?:ying|ication) Totals(?: \(English\))?$/i;
const TITLE = /^(20\d\d) Canadian Masters (?:Nationals|(?:Weightlifting )?Championships)\s*[-–—]\s*(Men|Women)['’]s Qualifying Totals$/i;
const AGES = WCHM_AGES.filter((age) => age <= 90);
const WCHM_ORIGINS: ReadonlySet<string> = new Set(['https://wchm.ca', 'https://www.wchm.ca']);

function onlyOfficialLink(hrefs: readonly string[], base: string, isExpected: (url: URL) => boolean = () => true): string | null {
  const links = new Map<string, string>();
  for (const href of hrefs) {
    const url = new URL(href, base);
    if (!WCHM_ORIGINS.has(url.origin) || !isExpected(url)) throw new Error('wch-masters-totals: unexpected destination for the championships or qualifying totals');
    links.set(url.pathname + url.search, url.href);
  }
  if (links.size > 1) throw new Error('wch-masters-totals: ambiguous championships or qualifying totals links');
  return [...links.values()][0] ?? null;
}

export function mastersChampionshipUrl(html: string, year: number): string | null {
  const linked = upcomingWchmCompetitions(html).flatMap(({ name, dates, href }) => (CHAMPIONSHIPS.test(name) && href !== null ? [{ href, year: yearOf(name) ?? yearOf(dates) }] : []));
  const wanted = linked.filter((championships) => championships.year === year);
  if (!wanted.length && linked.some((championships) => championships.year === null)) throw new Error('wch-masters-totals: the homepage links the championships without a year');
  return onlyOfficialLink(wanted.map(({ href }) => href), WCHM_HOME);
}

export function mastersTotalsUrl(html: string, event: string): string | null {
  const totals = parseHtml(html).querySelectorAll('a[href]').filter((anchor) => TOTALS.test(squash(anchor.text)));
  return onlyOfficialLink(totals.map((anchor) => anchor.getAttribute('href') ?? ''), event, (url) => /\.pdf$/i.test(url.pathname));
}

export function parseMastersTotals(pages: readonly (readonly string[])[], year: number): QualifyingTotalSet {
  const rows: QualifyingTotalSet['rows'] = [];
  const genders = new Set<string>();
  for (const page of pages) {
    const lines = page.map(squash).filter(Boolean);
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
