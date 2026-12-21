import { classKey } from '../../../lib/normalize';
import { wchFullName } from '../../../lib/wch';
import { isValidIsoDate } from '../../../lib/validation';
import type { Cell } from '../../../lib/xlsx';
import { recordDate, recordHolder } from '../holder';
import { mastersGroup } from '../wchMastersRecords';
import { documentDay } from '../wchDates';
import { squash, wchRecordDate, wchWeightClass } from '../wchRecords';
import { blankRecord, setLift, type LiftName, type WsoRecord } from '../wso/common';

type Group = { gender: string; ageCategory: string };
type Mark = Group & { weightClass: string; lift: string; value: Cell | undefined; name: string; date?: Cell | undefined; location?: string };

export function provincialMasters(gender: string, band: string): Group {
  const match = /^(\d\d)(?:(?:-|–)(\d\d)|\+)?$/.exec(band);
  const group = match && mastersGroup((gender === 'Men' ? 'M' : 'W') + match[1]);
  if (!group || group.gender !== gender || (match?.[2] && Number(match[2]) !== Number(match[1]) + 4)) throw new Error(`unknown Masters group ${gender} ${band}`);
  return group;
}

function liftName(label: string): LiftName {
  const normalized = label.toLowerCase().replace(/[\s&-]+/g, '');
  if (normalized === 'snatch' || normalized === 'arraché') return 'snatch';
  if (normalized === 'cj' || normalized === 'cleanjerk' || normalized === 'cleanandjerk' || normalized === 'épauléjeté') return 'cj';
  if (normalized === 'total') return 'total';
  throw new Error(`unrecognized provincial record lift ${label}`);
}

function achievementDate(cell: Cell | undefined) {
  const iso = wchRecordDate(cell);
  if (iso || typeof cell !== 'string') return iso;
  if (/^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}$/.test(cell.trim())) return documentDay(cell.replace(/[.-]/g, '/'), null, true) ?? undefined;
  const date = recordDate(cell.replace(/^(\d+)[- ]([A-Za-z]+)-(\d{4})$/, '$1 $2 $3').replace(/^([A-Za-z]+)[- ](\d+)-(\d{4})$/, '$1 $2 $3'));
  return date && isValidIsoDate(date) ? date : undefined;
}

export function provinceTable(wso: string, names: 'unstructured' | 'givenFirst' = 'unstructured') {
  const classes = new Map<string, WsoRecord>();
  const seen = new Set<string>();
  function add(mark: Mark) {
    const { gender, ageCategory } = mark;
    const label = squash(mark.weightClass).toLowerCase().replace(/\s+/g, '').replace(/kgs$/, 'kg');
    if (!/^(?:[+>]?\d{2,3}\+?(?:kg)?|\d{2,3}kg\+)$/.test(label)) throw new Error(`${wso} has an unreadable weight class ${label}`);
    const weightClass = wchWeightClass(label).replace(/kg$/, '');
    const field = liftName(mark.lift);
    const key = classKey({ gender, ageCategory, weightClass });
    const unique = key + field;
    if (seen.has(unique)) throw new Error(`duplicate ${wso} ${field} for ${key}`);
    seen.add(unique);
    const name = squash(mark.name);
    const text = squash(String(mark.value ?? ''))
      .replace(/\s*kg$/i, '')
      .replace(',', '.');
    if ((!text || text === '0') && (!name || /^no record$/i.test(name))) return;
    if (!/^\d+(?:\.\d+)?$/.test(text) || Number(text) <= 0 || !Number.isFinite(Number(text))) throw new Error(`${wso} ${field} has an invalid mark for ${key}`);
    const value = Number(text);
    const entry = classes.get(key) ?? blankRecord(wso, ageCategory, gender, weightClass);
    const holder = recordHolder(value, names === 'givenFirst' ? name : wchFullName(name), achievementDate(mark.date), mark.location);
    setLift(entry, field, value, holder);
    classes.set(key, entry);
  }
  function records() {
    if (!classes.size) throw new Error(`${wso} has no readable record classes`);
    return [...classes.values()];
  }
  return { add, records };
}

export function requireSections(actual: Set<string>, expected: readonly string[], source: string) {
  const missing = expected.filter((key) => !actual.has(key));
  if (missing.length) throw new Error(`${source} is missing ${missing.join(', ')}`);
}
