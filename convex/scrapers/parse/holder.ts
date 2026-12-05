import { DAY_MS, isoDateOf, MONTH_NUMBERS as MONTHS, pad2 as pad } from '../../lib/dates';
import { itemAt, groupOf } from '../../lib/json';
import { pyInt } from '../lib/numbers';

export type RecordHolder = { name: string; date?: string; location?: string };

const STANDARD = /^(?:(?:world|record|wso|state|american|national)\s+)?standard$/i;
const EMPTY = /^(?:-+|–|—|#?n\/?a|none|tbd|vacant|open)?$/i;

function iso(year: number, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${year}-${pad(month)}-${pad(day)}`;
}

export function recordDate(raw: string | null | undefined): string | undefined {
  const text = (raw ?? '').replace(/\s+/g, ' ').trim();
  if (EMPTY.test(text)) return undefined;
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(text);
  if (m) return iso(Number(m[1]), Number(m[2]), Number(m[3])) ?? text;
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(text);
  if (m) {
    const year = itemAt(m, 3).length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    return iso(year, Number(m[1]), Number(m[2])) ?? text;
  }
  m = /^(\d{1,2})\s+([A-Za-z]{3,})\.?\s+(\d{4})$/.exec(text);
  let month = m ? MONTHS[groupOf(m, 2).slice(0, 3).toLowerCase()] : undefined;
  if (m && month) return iso(Number(m[3]), month, Number(m[1])) ?? text;
  m = /^([A-Za-z]{3,})\.?\s+(\d{1,2}),?\s+(\d{4})$/.exec(text);
  month = m ? MONTHS[groupOf(m, 1).slice(0, 3).toLowerCase()] : undefined;
  if (m && month) return iso(Number(m[3]), month, Number(m[2])) ?? text;
  return text;
}

const DATE_CORRECTIONS: readonly { name: string; written: string; date: string }[] = [
  { name: 'KULYK, Tamara', written: '11-June-0206', date: '2026-06-11' },
  { name: 'CASSIDY, Wes', written: '10-June-0206', date: '2026-06-10' },
  { name: 'SHNEIDMAN, Yakov', written: '2016-06-09', date: '2026-06-09' },
  { name: 'Asher Hayhoe', written: '12//5/26', date: '2025-12-05' },
  { name: 'Xander Whitlock', written: '2026-12-07', date: '2025-12-07' },
  { name: 'Kellie Moylan', written: '2026-12-04', date: '2025-12-04' },
];

const FUTURE_SLACK_DAYS = 2;

export function correctRecordDate(name: string, date: string | undefined, today: Date): string | undefined {
  if (date === undefined) return undefined;
  const known = DATE_CORRECTIONS.find((c) => c.name === name && c.written === date);
  if (known) return known.date;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  const latest = isoDateOf(today.getTime() + FUTURE_SLACK_DAYS * DAY_MS);
  if (date > latest) {
    throw new Error(`record date ${date} for ${JSON.stringify(name)} is in the future (a year written wrong? add it to DATE_CORRECTIONS in parse/holder.ts)`);
  }
  return date;
}

export function recordLocation(...parts: (string | null | undefined)[]): string | undefined {
  const kept = parts.map((part) => (part ?? '').replace(/\s+/g, ' ').trim()).filter((part) => !EMPTY.test(part));
  return kept.length ? [...new Set(kept)].join(', ') : undefined;
}

export function recordHolder(
  value: number | null | undefined,
  name: string | null | undefined,
  date?: string | null,
  ...location: (string | null | undefined)[]
): RecordHolder | undefined {
  if (value === null || value === undefined || value <= 0) return undefined;
  const cleaned = (name ?? '').replace(/\s+/g, ' ').trim();
  const holder: RecordHolder = { name: EMPTY.test(cleaned) || STANDARD.test(cleaned) ? 'Standard' : cleaned };
  const when = correctRecordDate(holder.name, recordDate(date), new Date());
  if (when) holder.date = when;
  const where = recordLocation(...location);
  if (where) holder.location = where;
  return holder;
}

export function setHolder<K extends string>(record: { [key in K]?: RecordHolder }, key: K, holder: RecordHolder | undefined): void {
  if (holder) record[key] = holder;
  else delete record[key];
}

const WHOLE_KG = /^(\d+) ?kg$/i;

export function recordLift(raw: string): number | null {
  const text = raw.replace(/\s+/g, ' ').trim();
  if (EMPTY.test(text) || STANDARD.test(text)) return null;
  const kg = WHOLE_KG.exec(text);
  if (kg) return Number(kg[1]);
  const value = pyInt(text);
  if (value === null) throw new Error(`unreadable lift value ${JSON.stringify(raw)}`);
  return value;
}
