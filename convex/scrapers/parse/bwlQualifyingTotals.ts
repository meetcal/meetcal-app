import { isRecord, itemAt } from '../../lib/json';
import { classKey } from '../../lib/normalize';
import { isValidIsoDate } from '../../lib/validation';
import { bareWeightClass, IWF_SENIOR_CLASSES_2026 } from '../../lib/weightClass';
import { parseHtml, unescapeHtml } from '../lib/html';
import { recordsPageHtml } from './bwlRecords';
import { squash } from './wchRecords';

const EVENTS = [
  { slug: 'english-age-group-championships', title: 'English Age Group Championships' },
  { slug: 'british-university-and-college-championships', title: 'BUCS Championships' },
  { slug: 'age-group-championships', title: 'British Age Group Championships' },
  { slug: 'british-championships', title: 'British Championships' },
  { slug: 'english-championships', title: 'England Championships' },
];

export const BWL_CHAMPIONSHIP_PAGES =
  'https://britishweightlifting.org/wp-json/wp/v2/pages?slug=' + EVENTS.map(({ slug }) => slug).join(',') + '&_fields=id,slug,content';

type File = { year: number; title: string; url: string };
type Gender = 'Men' | 'Women';
type Total = { gender: Gender; ageCategory: string; weightClass: string; qualifyingTotal: number; invitationTotal?: number };
export type BritishTotals = { eventName: string; url: string; rows: Total[] };

export function britishTotalsFiles(payload: unknown, today: string): File[] {
  if (!Array.isArray(payload)) throw new Error('expected British championship pages');
  const files: File[] = [];
  for (const { slug, title } of EVENTS) {
    const pages = (payload as unknown[]).filter((page) => isRecord(page) && page.slug === slug);
    if (pages.length !== 1) throw new Error('expected one championship page for ' + slug);
    const doc = parseHtml(recordsPageHtml(pages));
    const dates = new Set(doc.querySelectorAll('[data-eh-countdown]').map((node) => node.getAttribute('data-eh-countdown')?.slice(0, 10)));
    const [date] = dates;
    if (!date || dates.size !== 1 || !isValidIsoDate(date)) throw new Error('missing or ambiguous event date for ' + slug);
    if (date < today) continue;
    const year = Number(date.slice(0, 4));
    const links = new Set<string>();
    for (const link of doc.querySelectorAll('.bwl-ai a.bwl-ai__dl')) {
      const href = unescapeHtml(link.getAttribute('href') ?? '');
      const label = squash(link.text + ' ' + href.split('/').pop());
      if (!/\b(?:qualif(?:ication|ying)|QS)\b/i.test(label.replaceAll('_', ' ')) || /para|powerlifting|polic(?:y|ies)/i.test(label)) continue;
      const file = new URL(href, BWL_CHAMPIONSHIP_PAGES);
      if (file.origin !== new URL(BWL_CHAMPIONSHIP_PAGES).origin || !/^\/wp-content\/uploads\/.*\.pdf$/i.test(file.pathname))
        throw new Error('unexpected qualification link for ' + slug);
      links.add(file.href);
    }
    if (links.size > 2) throw new Error('too many qualification files for ' + slug);
    for (const url of links) files.push({ year, title, url });
  }
  return files;
}

const YOUTH_CLASSES = {
  U15: { Men: ['51', '55', '60', '65', '70', '75', '85', '85+'], Women: ['41', '45', '49', '53', '57', '61', '69', '69+'] },
  U17: { Men: ['55', '60', '65', '70', '75', '85', '95', '95+'], Women: ['45', '49', '53', '57', '61', '69', '77', '77+'] },
};

function total(gender: Gender, ageCategory: string, weight: string, minimum: string, invitation?: string): Total {
  const weightClass = bareWeightClass(weight);
  const classes = ageCategory === 'U15' || ageCategory === 'U17' ? YOUTH_CLASSES[ageCategory] : IWF_SENIOR_CLASSES_2026;
  if (!classes[gender].some((label) => label === weightClass)) throw new Error('unexpected British weight class ' + [gender, ageCategory, weight].join(' '));
  if (!/^[1-9]\d{0,2}$/.test(minimum) || (invitation !== undefined && (!/^[1-9]\d{0,2}$/.test(invitation) || Number(invitation) < Number(minimum))))
    throw new Error('invalid British minimum or invitation total');
  return {
    gender,
    ageCategory,
    weightClass: weightClass + 'kg',
    qualifyingTotal: Number(minimum),
    ...(invitation ? { invitationTotal: Number(invitation) } : {}),
  };
}

function block(lines: string[], header: string, size = 8, occurrence = 0) {
  const starts = lines.flatMap((line, i) => (line === header ? [i] : []));
  const start = starts[occurrence];
  if (start === undefined) throw new Error('missing British qualification header ' + header);
  const rows: string[][] = [];
  for (const line of lines.slice(start + 1, start + 1 + size + 6)) {
    if (!/^\+?\d+\+?kg\b/i.test(line)) {
      if (rows.length === size) break;
      if (line === header || /^(?:Final Version Page \d+ of \d+|U15 U15 U15 U17 U17 U17|Qualification Qualification)$/.test(line)) continue;
      break;
    }
    rows.push(line.split(' '));
    if (rows.length > size) throw new Error('extra classes below ' + header);
  }
  if (rows.length !== size) throw new Error('incomplete table below ' + header);
  return rows;
}

function columns(row: string[], count: number) {
  if (row.length !== count) throw new Error('unexpected number of columns in British qualifying totals');
  return (i: number) => itemAt(row, i);
}

function ageGroupTotals(lines: string[]) {
  const rows: Total[] = [];
  for (const [i, gender] of (['Men', 'Women'] as const).entries()) {
    const older = 'Category U20 invitation U20 minimum U23 invitation U23 minimum';
    const younger = 'category invitation minimum category invitation minimum';
    const group = lines.indexOf('U15 & U17 invitation and qualification totals (kg)');
    if (group < 0) throw new Error('missing British youth qualification table');
    const section = lines.slice(group);
    for (const row of block(lines, older, 8, i)) {
      const c = columns(row, 5);
      rows.push(total(gender, 'U20', c(0), c(2), c(1)), total(gender, 'U23', c(0), c(4), c(3)));
    }
    const label = section.indexOf(gender);
    if (label === -1) throw new Error('missing British youth group ' + gender);
    for (const row of block(section.slice(label), younger)) {
      const c = columns(row, 6);
      rows.push(total(gender, 'U15', c(0), c(2), c(1)), total(gender, 'U17', c(3), c(5), c(4)));
    }
  }
  return rows;
}

function separateInvitationTables(lines: string[]) {
  const rows: Total[] = [];
  for (const older of [true, false]) {
    const label = older ? 'U20 U23 U20 U23' : 'Men U15 Men U17 Women U15 Women U17';
    const invitations = block(lines, label);
    const minimums = block(lines, label, 8, 1);
    for (const [i, row] of minimums.entries()) {
      const min = columns(row, older ? 6 : 8);
      const inv = columns(itemAt(invitations, i), row.length);
      for (const [j, gender] of (['Men', 'Women'] as const).entries()) {
        for (const [k, age] of (older ? ['U20', 'U23'] : ['U15', 'U17']).entries()) {
          const category = older ? j * 3 : j * 4 + k * 2;
          if (min(category) !== inv(category)) throw new Error('mismatched invitation and minimum weight classes');
          const mark = category + 1 + (older ? k : 0);
          rows.push(total(gender, age, min(category), min(mark), inv(mark)));
        }
      }
    }
  }
  return rows;
}

function mastersTotals(lines: string[]) {
  const ages = Array.from({ length: 11 }, (_, i) => 35 + i * 5);
  const rows: Total[] = [];
  for (const gender of ['Men', 'Women'] as const) {
    const header = ages.map((age) => gender[0] + String(age)).join(' ') + '+';
    for (const row of block(lines, header)) {
      const c = columns(row, ages.length + 1);
      for (const [i, age] of ages.entries()) rows.push(total(gender, 'Masters ' + age, c(0), c(i + 1)));
    }
  }
  return rows;
}

function seniorTotals(lines: string[], university: boolean) {
  const header = university ? 'Weight Class Minimum Weight Class Minimum' : 'Category (Women) Total Category (Men) Total';
  const category = university ? 'University' : 'Senior';
  return block(lines, header).flatMap((row) => {
    const c = columns(row, 4);
    return [total('Women', category, c(0), c(1)), total('Men', category, c(2), c(3))];
  });
}

export function parseBritishTotals({ year, title, url }: File, pages: string[][]): BritishTotals {
  const cover = itemAt(pages, 0).slice(0, 7).map(squash).join(' ');
  const university = title === 'BUCS Championships';
  const masters = /\bMasters Championships\b/i.test(cover);
  const name = masters ? title.replace(/ Championships$/, ' Masters Championships') : title;
  const event = university ? 'BUCS' : name;
  const printed = cover.replace(/\bEnglish (?=(?:Masters )?Championships)/g, 'England ');
  if (
    !printed.includes(event) ||
    !/Qualification System/i.test(printed) ||
    /\b20\d\d\b/.exec(printed)?.[0] !== String(year) ||
    /para powerlifting/i.test(printed)
  )
    throw new Error('wrong event or year in British qualification document for ' + title);
  const lines = pages.flat().map((line) => squash(line).replace(/(\d\+?) kg\b/g, '$1kg'));
  const ageGroup = title.includes('Age Group');
  const rows = ageGroup
    ? lines.includes('U20 U23 U20 U23')
      ? separateInvitationTables(lines)
      : ageGroupTotals(lines)
    : masters
      ? mastersTotals(lines)
      : seniorTotals(lines, university);
  if (new Set(rows.map(classKey)).size !== rows.length) throw new Error('duplicate British qualifying classes');
  return { eventName: year + ' ' + name, url, rows };
}
