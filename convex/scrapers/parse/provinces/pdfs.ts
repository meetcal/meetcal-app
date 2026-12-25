import type { Gender } from '../../../lib/gender';
import { RECORD_PROVINCES } from '../../../lib/wsoSources';
import { type PdfLine } from '../../lib/pdf';
import { isoDate } from '../wchDates';
import { mastersGroup } from '../wchMastersRecords';
import { GENDERS, NATIONAL_AGES } from '../wchRecords';
import { regionalTable, provincialMasters, requireSections } from '../regionalRecords';
import { squash } from '../../../lib/normalize';

const { ON, QC, MB } = RECORD_PROVINCES;
const ON_DIVISIONS: Record<string, string> = { JUVI: 'U15', YOUTH: 'Youth', JUNIOR: 'Junior', SENIOR: 'Senior' };

type Pages = readonly (readonly PdfLine[])[];
const joined = (line: PdfLine) => squash(line.runs.map(({ text }) => text).join(' '));

export function parseOnRecords(pages: Pages) {
  const table = regionalTable(ON, 'givenFirst');
  const sections = new Set<string>();
  for (const line of pages.flat()) {
    const cells = line.runs.map(({ text }) => squash(text));
    const [code = '', weightClass = '', lift = '', surname = '', given = ''] = cells;
    const group = /^([WM])(JUVI|YOUTH|JUNIOR|SENIOR|\d{2})$/.exec(code);
    if (!group) continue;
    const gender = group[1] === 'W' ? 'Women' : 'Men';
    const ageCategory = ON_DIVISIONS[group[2] ?? ''] ?? mastersGroup(code)?.ageCategory;
    const when = cells.findIndex((cell) => /^\d{4}-\d{2}-\d{2}$/.test(cell));
    const date = cells[when];
    if (!ageCategory || when < 6) throw new Error(`unrecognized ${ON} record ${line.text}`);
    const value = cells[when - 1];
    const empty = date === '1900-01-01' && value === '0';
    if (!empty && (when < 8 || !surname || !given || !/^\d{4}$/.test(cells[5] ?? ''))) throw new Error(`missing ${ON} record holder for ${code} ${weightClass}`);
    table.add({ gender, ageCategory, weightClass, lift, value, name: empty ? '' : `${given} ${surname}`, date, location: cells[when + 1] });
    sections.add(`${gender} ${ageCategory}`);
  }
  requireSections(
    sections,
    GENDERS.flatMap((gender) => [...Object.values(ON_DIVISIONS), 'Masters 30'].map((age) => `${gender} ${age}`)),
    ON,
  );
  return table.records();
}

const QC_MARK = /^(?:(\d{2,3}\s*kg\s*\+?)\s*)?(Arraché|Épaulé-jeté|Total)\s+(\d+(?:[.,]\d+)?)\s*kg\s+(.+?)\s+\p{Lu}{3}\s+(?:(\d{2})-)?(\d{2})-(\d{4})$/u;

export function parseQcRecords(pages: Pages, gender: Gender) {
  const table = regionalTable(QC);
  const sections = new Set<string>();
  let ageCategory = '';
  let weightClass = '';
  for (const line of pages.flat()) {
    const text = joined(line).replace(/-\s+/g, '-');
    const group = /\b(HOMMES|FEMMES) (JUNIORS|S[ÉE]NIORS)$/i.exec(text);
    if (group) {
      if ((group[1]?.toUpperCase() === 'HOMMES' ? 'Men' : 'Women') !== gender) throw new Error(`wrong ${QC} records PDF for ${gender}`);
      ageCategory = group[2]?.toUpperCase() === 'JUNIORS' ? 'Junior' : 'Senior';
      weightClass = '';
      continue;
    }
    if (!/Arraché|Épaulé-jeté|^Total/.test(text)) continue;
    const match = QC_MARK.exec(text);
    if (!match || !ageCategory) throw new Error(`unrecognized ${QC} record ${text}`);
    const [, label, lift = '', value, name = '', day, month, year] = match;
    if (label) weightClass = label;
    if ((lift === 'Arraché') !== !!label) throw new Error(`misaligned ${QC} class ${text}`);
    const date = day ? (isoDate(Number(year), Number(month), Number(day)) ?? undefined) : undefined;
    table.add({ gender, ageCategory, weightClass, lift, value, name, date });
    sections.add(ageCategory);
  }
  requireSections(sections, NATIONAL_AGES, QC);
  return table.records();
}

function mbMark(text: string) {
  if (!text) return { name: '', value: undefined };
  const match = /^(.+?)\s+(\d+(?:[.,]\d+)?)\s+(.+)$/.exec(text);
  if (!match) throw new Error(`unrecognized ${MB} record ${text}`);
  const [, name = '', value, details = ''] = match;
  const date = /(\d{1,2}-[A-Za-z]+-\d{4})$/.exec(details)?.[1] ?? /([A-Za-z]+ \d{1,2})\/(\d{2})\b/.exec(details)?.[0]?.replace('/', ' 20');
  const location = /\bCan Mast \d{4}$/.exec(details)?.[0];
  return { name, value, date, location };
}

export function parseMbRecords(pages: Pages, group: Gender | 'Masters') {
  const table = regionalTable(MB);
  const masters = group === 'Masters';
  let gender = masters ? '' : group;
  let ageCategory = masters ? '' : 'Senior';
  const sections = new Set<string>();
  let snatch: string | undefined;
  let middle: { weightClass: string; cj: string } | undefined;
  for (const line of pages.flat()) {
    const text = joined(line);
    const band = /Masters\s*(\d{2}(?:-\d{2}|\+))$/i.exec(text)?.[1];
    if (band && masters) {
      const next = provincialMasters('Men', band).ageCategory;
      if (next !== ageCategory) gender = '';
      ageCategory = next;
      continue;
    }
    const sex = /^(Male|Female) Weight Class\b/i.exec(text)?.[1];
    if (sex && masters) {
      gender = sex.toLowerCase() === 'male' ? 'Men' : 'Women';
      continue;
    }
    const lift = /^(?:(\d{2,3}\+?) )?(Snatch|Clean & Jerk|Total)(?: (.*))?$/.exec(text);
    if (!lift) continue;
    const [, label, field, mark = ''] = lift;
    if (!gender || !ageCategory) throw new Error(`missing ${MB} gender or age`);
    if (field === 'Snatch' && snatch === undefined) {
      snatch = mark;
    } else if (field === 'Clean & Jerk' && snatch !== undefined && !middle && label) {
      middle = { weightClass: label, cj: mark };
    } else if (field === 'Total' && middle && snatch !== undefined) {
      const heading = { gender, ageCategory, weightClass: middle.weightClass };
      for (const [liftName, data] of [
        ['Snatch', snatch],
        ['Clean & Jerk', middle.cj],
        ['Total', mark],
      ] as const) {
        table.add({ ...heading, lift: liftName, ...mbMark(data) });
      }
      sections.add(gender);
      snatch = undefined;
      middle = undefined;
    } else throw new Error(`misaligned ${MB} lifts ${text}`);
  }
  if (snatch !== undefined || middle) throw new Error(`incomplete ${MB} record class`);
  requireSections(sections, masters ? GENDERS : [group], MB);
  return table.records();
}
