import { isOwnKey } from '../../../lib/json';
import { recordHolder } from '../holder';
import type { WsoRecord } from './common';

const MONTH = String.raw`(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)`;
const MONTH_DATE = String.raw`${MONTH}\.?\s+\d{1,2},?\s+\d{4}`;
const ROW = new RegExp(
  String.raw`^(U\d+|JR|Open|[WM]\d{2})\s+([FM])\s+((?:>\s*)?\d+\+?)\s+(Snatch|Clean\s*&\s*Jerk|Total)\s+(\d+(?:\.\d+)?)(?:\s*kg)?\s+(.+?)\s*(\d{4}-\d{2}-\d{2}|${MONTH_DATE})(?!\d)(?:\s+(.+))?`,
  'i',
);
const RECORD_ROW_PREFIX = /^(?:U\d+|JR|Open|[WM]\d{2})\s+[FM]\s+/i;
const MIN_RECORD_ROWS = 150;
const MIN_LIFT_VALUES = 3 * MIN_RECORD_ROWS;
const ADULT_AGE_GROUPS = ['Junior', 'Senior', ...Array.from({ length: 12 }, (_, i) => `Masters ${35 + i * 5}`)];
const PAGE_FOOTER = /^(?:Page\s+)?(\d{1,3})\s+of\s+\d{1,3}(?:\s|$)/i;
const LIFT_FIELDS = { snatch: 'snatchRecord', 'clean&jerk': 'cjRecord', total: 'totalRecord' } as const;
type LiftField = (typeof LIFT_FIELDS)[keyof typeof LIFT_FIELDS];
const HOLDER_FIELDS = { snatchRecord: 'snatchBy', cjRecord: 'cjBy', totalRecord: 'totalBy' } as const;
type Parsed = Omit<WsoRecord, LiftField> & Partial<Record<LiftField, number>>;

const VIEW_RECORDS_LINK = /<a[^>]+href="([^"]+\.pdf)"[^>]*>\s*View(?:\s+the)?\s+Records\s*<\/a>/gi;
const RECORDS_HEADING = /<h[1-6][^>]*>\s*Illinois State Records\s*<\/h[1-6]>/i;
const FILE_DATE = /(20\d{6})[^/]*\.pdf$/i;

export function illinoisPdfHref(pageHtml: string): string {
  const heading = RECORDS_HEADING.exec(pageHtml)?.index ?? pageHtml.lastIndexOf('Illinois State Records');
  if (heading === -1) throw new Error('Could not find the Illinois State Records section on the page');
  const open = pageHtml.lastIndexOf('<section', heading);
  const close = pageHtml.indexOf('</section>', heading);
  const section = pageHtml.slice(open === -1 ? heading : open, close === -1 ? undefined : close);
  const hrefs = [...section.matchAll(VIEW_RECORDS_LINK)].map((m) => m[1] ?? '');
  if (!hrefs.length) throw new Error('Could not find the Illinois records PDF URL on the page');
  const dateOf = (href: string) => FILE_DATE.exec(href)?.[1] ?? '';
  return hrefs.reduce((newest, href) => (dateOf(href) > dateOf(newest) ? href : newest));
}

function weightClass(raw: string): string {
  const text = raw.trim().toLowerCase().replaceAll('kg', '').replaceAll(' ', '');
  if (text.startsWith('>')) return `${text.slice(1).replace(/\++$/, '')}+`;
  return text;
}

function ageCategory(rawAge: string, rawGender: string): string {
  const age = rawAge.trim().toUpperCase();
  if (age.startsWith('U')) return age;
  if (age === 'JR') return 'Junior';
  if (age === 'OPEN') return 'Senior';
  const masters = /^([WM])(\d{2})$/.exec(age);
  if (!masters) throw new Error(`Unsupported Illinois age group: ${rawAge}`);
  if (masters[1] !== (rawGender.trim().toUpperCase() === 'F' ? 'W' : 'M')) throw new Error(`Illinois age/gender mismatch: age=${rawAge}, gender=${rawGender}`);
  return `Masters ${masters[2]}`;
}

export function parseIllinois(lines: readonly string[], wso: string): { records: WsoRecord[]; warnings: string[] } {
  const warnings: string[] = [];
  const grouped = new Map<string, Parsed>();
  const unparsed: string[] = [];
  const pages: number[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    const footer = PAGE_FOOTER.exec(line);
    if (footer) {
      pages.push(Number(footer[1]));
      continue;
    }
    const match = ROW.exec(line);
    if (!match) {
      if (RECORD_ROW_PREFIX.test(line)) unparsed.push(line);
      continue;
    }
    const [, age = '', rawGender = '', weight = '', lift = '', value, holder, date, place] = match;
    const gender = rawGender.toUpperCase() === 'F' ? 'Women' : 'Men';
    const record: Parsed = { wso, ageCategory: ageCategory(age, rawGender.toUpperCase()), gender, weightClass: weightClass(weight) };
    const key = JSON.stringify([record.ageCategory, gender, record.weightClass]);
    const entry = grouped.get(key) ?? record;
    grouped.set(key, entry);
    const liftName = lift.toLowerCase().replace(/\s+/g, '');
    if (!isOwnKey(LIFT_FIELDS, liftName)) throw new Error(`${wso}: unknown lift ${JSON.stringify(lift)}`);
    const field = LIFT_FIELDS[liftName];
    const parsed = Number(value);
    const existing = entry[field];
    if (existing === undefined || (existing === 0 && parsed > 0)) {
      if (existing === 0) warnings.push(`Preferred non-zero duplicate (${parsed}) over zero: ${line}`);
      entry[field] = parsed;
      entry[HOLDER_FIELDS[field]] = recordHolder(parsed, holder, date, place);
    } else if (existing !== parsed) {
      if (parsed === 0) warnings.push(`Ignored zero duplicate in favor of ${existing}: ${line}`);
      else throw new Error(`Conflicting Illinois values for ${field}: ${existing} and ${parsed}: ${line}`);
    }
  }
  if (unparsed.length) throw new Error(`Could not parse ${unparsed.length} Illinois record rows:\n${unparsed.slice(0, 5).join('\n')}`);

  const parsedRecords = [...grouped.values()];
  validate(parsedRecords, pages, warnings);
  const records = parsedRecords.map((r) => ({ ...r, snatchRecord: r.snatchRecord ?? null, cjRecord: r.cjRecord ?? null, totalRecord: r.totalRecord ?? null }));
  return { records, warnings };
}

function validate(records: Parsed[], pages: readonly number[], warnings: string[]) {
  const seen = new Set(pages);
  const gaps = Array.from({ length: Math.max(0, ...pages) }, (_, i) => i + 1).filter((page) => !seen.has(page));
  if (gaps.length) throw new Error(`Illinois PDF is missing pages ${gaps.join(', ')} (by its page footers)`);
  if (records.length < MIN_RECORD_ROWS) throw new Error(`Illinois PDF yielded only ${records.length} record rows; expected at least ${MIN_RECORD_ROWS}`);
  const fields = Object.values(LIFT_FIELDS);
  const liftValues = records.reduce((count, r) => count + fields.filter((f) => r[f] !== undefined).length, 0);
  if (liftValues < MIN_LIFT_VALUES) throw new Error(`Illinois PDF yielded only ${liftValues} lift values; expected at least ${MIN_LIFT_VALUES}`);
  for (const gender of ['Men', 'Women']) {
    const actual = new Set(records.filter((r) => r.gender === gender).map((r) => r.ageCategory));
    const missing = ADULT_AGE_GROUPS.filter((age) => !actual.has(age));
    if (missing.length) throw new Error(`Illinois PDF is missing ${gender} age groups: ${missing.join(', ')}`);
  }
  const classes = new Map<string, { Women: number; Men: number }>();
  for (const r of records) {
    const counts = classes.get(r.ageCategory) ?? { Women: 0, Men: 0 };
    if (r.gender === 'Women' || r.gender === 'Men') counts[r.gender] += 1;
    classes.set(r.ageCategory, counts);
  }
  for (const [age, { Women, Men }] of classes) {
    if (Women !== Men) throw new Error(`Illinois PDF has ${Women} Women and ${Men} Men ${age} classes (part of the PDF not read?)`);
  }
  const labels: [LiftField, string][] = [
    ['snatchRecord', 'snatch'],
    ['cjRecord', 'clean & jerk'],
    ['totalRecord', 'total'],
  ];
  for (const r of records) {
    const identity = `${r.ageCategory} ${r.gender} ${r.weightClass}`;
    const missing = labels.filter(([field]) => r[field] === undefined).map(([, label]) => label);
    if (missing.length) warnings.push(`Source row is missing ${missing.join(', ')}: ${identity}`);
    const lifts = [r.snatchRecord, r.cjRecord].filter((x): x is number => x !== undefined);
    if (r.totalRecord && lifts.length && r.totalRecord < Math.max(...lifts)) {
      warnings.push(`Source total (${r.totalRecord}) is below an individual lift (${Math.max(...lifts)}): ${identity}`);
    }
    checkTotal(r, identity, warnings);
  }
}

const TOTAL_CORRECTIONS: readonly { ageCategory: string; gender: string; weightClass: string; written: number; total: number }[] = [
  { ageCategory: 'Masters 40', gender: 'Women', weightClass: '69', written: 1580, total: 150 },
];

function checkTotal(r: Parsed, identity: string, warnings: string[]) {
  const correction = TOTAL_CORRECTIONS.find(
    (c) => c.ageCategory === r.ageCategory && c.gender === r.gender && c.weightClass === r.weightClass && c.written === r.totalRecord,
  );
  if (correction) {
    warnings.push(`Corrected source total ${correction.written} to ${correction.total} (checked against results): ${identity}`);
    r.totalRecord = correction.total;
    return;
  }
  const { snatchRecord: snatch, cjRecord: cj, totalRecord: total } = r;
  if (!snatch || !cj || !total || total <= snatch + cj || r.totalBy?.name === 'Standard') return;
  warnings.push(`Source total (${total}) is above snatch + clean & jerk (${snatch + cj}); kept as written: ${identity}`);
}
