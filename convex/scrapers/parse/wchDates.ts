import { MONTH_NUMBERS, pad2 } from '../../lib/dates';
import { isValidIsoDate } from '../../lib/validation';
import { excelDate } from '../lib/xlsxRead';

const YEAR = /(?<!\d)((?:19|20)\d{2})(?!\d)/;
export function isoDate(year: number, month: number, day: number): string | null {
  const date = `${year}-${pad2(month)}-${pad2(day)}`;
  return isValidIsoDate(date) ? date : null;
}

export type YearFor = (month: number) => number | null;

export type FoundDate = { date: string; index: number; length: number };

const MONTH_NAME = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?(?![a-z])';
const DAY_OF_MONTH = '(\\d{1,2})(?:st|nd|rd|th)?(?!\\d)';
const WEEKDAY = '(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day,?\\s*)?';
const ISO_DATE = /(?<!\d)((?:19|20)\d{2})[-/](\d{1,2})[-/](\d{1,2})(?:\/(\d{1,2}))?(?!\d)/;
const NUMERIC_DATE = /(?<!\d)(\d{1,2})\/(\d{1,2})\/((?:19|20)\d{2})(?!\d)/;
const NAMED_DATES = new RegExp(
  `${WEEKDAY}${MONTH_NAME}\\s*${DAY_OF_MONTH}(?:\\s*(?:-|–|/|&|to)\\s*(?:${MONTH_NAME}\\s*)?${DAY_OF_MONTH})?(?:\\s*[,.]?\\s*((?:19|20)\\d{2}))?`,
  'gi',
);

const monthNumber = (name: string) => MONTH_NUMBERS[name.slice(0, 3).toLowerCase()] ?? 0;

export function findDate(text: string, yearFor: YearFor): FoundDate | null {
  const iso = ISO_DATE.exec(text);
  if (iso) {
    const [whole, year = '', month = '', day = '', lastDay] = iso;
    const date = isoDate(Number(year), Number(month), Number(lastDay ?? day));
    return date ? { date, index: iso.index, length: whole.length } : null;
  }
  const numeric = NUMERIC_DATE.exec(text);
  if (numeric) {
    const [whole, month = '', day = '', year = ''] = numeric;
    const date = isoDate(Number(year), Number(month), Number(day));
    return date ? { date, index: numeric.index, length: whole.length } : null;
  }
  const namedDates = [...text.matchAll(NAMED_DATES)];
  const named = namedDates[namedDates.length - 1];
  if (!named) return null;
  const [whole, startMonthName = '', startDay = '', endMonthName, endDay, yearText] = named;
  const month = endMonthName ? monthNumber(endMonthName) : monthNumber(startMonthName);
  const year = yearText ? Number(yearText) : yearFor(month);
  if (year === null) return null;
  const date = isoDate(year, month, Number(endDay ?? startDay));
  return date ? { date, index: named.index ?? 0, length: whole.trimEnd().length } : null;
}

export const yearOf = (text: string): number | null => {
  const match = YEAR.exec(text);
  return match ? Number(match[1]) : null;
};

export const QC_MONTHS: Readonly<Record<string, number>> = {
  janv: 1,
  févr: 2,
  mars: 3,
  avr: 4,
  mai: 5,
  juin: 6,
  juil: 7,
  août: 8,
  sept: 9,
  oct: 10,
  nov: 11,
  déc: 12,
};
const FIRST_MEET_YEAR = 2000;
const LAST_MEET_YEAR = 2099;
const ISO = /\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b/g;
const SLASH = /\b(\d{1,2})\/(\d{1,2})\/(\d{2}|20\d{2})\b/;
const DAY_FIRST = /\b(\d{1,2})-(\d{1,2})-(20\d{2})\b/;
const DAY_NAMED =
  /\b(\d{1,2})(?:er|st|nd|rd|th)?\s+(janv(?:ier)?|févr(?:ier)?|mars|avr(?:il)?|mai|juin|juil(?:let)?|août|sept(?:embre)?|oct(?:obre)?|nov(?:embre)?|déc(?:embre)?|january|february|march|april|may|june|july|august|september|october|november|december)\.?\s*,?\s*(20\d{2})\b/i;
const DATE_SERIAL = /^\d{5}(?:\.\d+)?$/;
const SEASON = /\b(20\d{2})[-/](20\d{2})\b/;

function validDay(year: number, month: number, day: number): string | null {
  if (year < FIRST_MEET_YEAR || year > LAST_MEET_YEAR) return null;
  return month > 12 && day <= 12 ? isoDate(year, day, month) : isoDate(year, month, day);
}

export function documentDay(text: string, year: number | null, labelled = false): string | null {
  const clean = text
    .replace(/(\d{1,2})-([A-Za-z]+)-(20\d\d)/g, '$1 $2 $3')
    .replace(/([a-z]+)\s+\d+\/\d+\/(\d+)$/i, '$1 $2')
    .replace(/[\u00ad‐‑]/g, '-')
    .replace(/-+/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
  const matches = [...clean.matchAll(ISO)];
  const iso = matches[matches.length - 1];
  if (iso) return validDay(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const slash = SLASH.exec(clean);
  if (slash) {
    const y = Number(slash[3]);
    const fullYear = y < 100 ? 2000 + y : y;
    if (y < 100 && !labelled && fullYear !== year) return null;
    return validDay(fullYear, Number(slash[1]), Number(slash[2]));
  }
  const dayFirst = DAY_FIRST.exec(clean);
  if (dayFirst) return isoDate(Number(dayFirst[3]), Number(dayFirst[2]), Number(dayFirst[1]));
  const named = DAY_NAMED.exec(clean);
  if (named) {
    const name = (named[2] ?? '').toLowerCase();
    const prefix = Object.keys(QC_MONTHS).find((key) => name.startsWith(key));
    const month = prefix ? QC_MONTHS[prefix] : monthNumber(name);
    if (month) return isoDate(Number(named[3]), month, Number(named[1]));
  }
  if (labelled && DATE_SERIAL.test(clean)) {
    const day = excelDate(Math.trunc(Number(clean)));
    if (Number(day.slice(0, 4)) >= FIRST_MEET_YEAR && Number(day.slice(0, 4)) <= LAST_MEET_YEAR) return day;
  }
  const normalized = clean.replace(/([a-z]+)\s+-\s+(\d+)\s+-\s+(20\d{2})/i, '$1 $2, $3').replace(/(\w+)\s+\d+\/\d+\/(\d+)$/, '$1 $2');
  return findDate(normalized, () => year)?.date ?? null;
}

export function printedYear(text: string, fallback: number | null): number | null {
  const season = SEASON.exec(text);
  if (season) return null;
  return yearOf(text) ?? fallback;
}

export function seasonDate(text: string, heading: string): string | null {
  const years = SEASON.exec(heading);
  if (!years || Number(years[1]) + 1 !== Number(years[2])) return null;
  return findDate(text, (month) => (month >= 9 ? Number(years[1]) : Number(years[2])))?.date ?? null;
}
