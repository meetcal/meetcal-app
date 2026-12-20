import { MONTH_NUMBERS, pad2 } from '../../lib/dates';
import { isValidIsoDate } from '../../lib/validation';
import { wchHyphens } from '../../lib/wch';
import { excelDate } from '../lib/xlsxRead';

const YEAR = /(?<!\d)((?:19|20)\d{2})(?!\d)/;
export function isoDate(year: number, month: number, day: number): string | null {
  const date = `${year}-${pad2(month)}-${pad2(day)}`;
  return isValidIsoDate(date) ? date : null;
}

export type YearFor = (month: number) => number | null;

export type FoundDate = { date: string; index: number; length: number };

const MONTH_NAME = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?(?![a-z])';
const THREE_DAYS = new RegExp(`\\b${MONTH_NAME}\\s+(\\d{1,2})/(\\d{1,2})/(\\d{1,2})\\b`, 'i');
const MONTH_SPAN = new RegExp(`\\b${MONTH_NAME}\\s+(\\d{1,2})\\s*/\\s*(\\d{1,2})\\s*/\\s*((?:19|20)\\d{2})(?!\\d)`, 'i');
const DAY_OF_MONTH = '(\\d{1,2})(?:st|nd|rd|th)?(?!\\d)';
const WEEKDAY = '(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day,?\\s*)?';
const ISO_DATE = /(?<!\d)((?:19|20)\d{2})[-/](\d{1,2})[-/](\d{1,2})(?:\/(\d{1,2}))?(?!\d)/;
const NUMERIC_DATE = /(?<!\d)(\d{1,2})\/(\d{1,2})\/((?:19|20)\d{2})(?!\d)/;
const NAMED_DATES = new RegExp(
  `${WEEKDAY}${MONTH_NAME}\\s*${DAY_OF_MONTH}(?:\\s*(?:-|–|/|&|to)\\s*(?:${MONTH_NAME}\\s*)?${DAY_OF_MONTH})?(?:\\s*[,.]?\\s*((?:19|20)\\d{2}))?`,
  'gi',
);

const monthNumber = (name: string) => MONTH_NUMBERS[name.slice(0, 3).toLowerCase()] ?? 0;

function unambiguousDay(year: number, first: number, second: number) {
  if (first !== second && first <= 12 && second <= 12) return null;
  return first > 12 ? isoDate(year, second, first) : isoDate(year, first, second);
}

function datedSpan(text: string, pattern: RegExp) {
  const first = pattern.exec(text);
  if (!first) return null;
  const rest = text.slice(first.index + first[0].length);
  const last = pattern.exec(rest);
  const range = last && /^\s*(?:[-–—]|to|au|à|&)\s*$/i.test(rest.slice(0, last.index)) ? last : null;
  return { end: range ?? first, index: first.index, length: first[0].length + (range ? range.index + range[0].length : 0) };
}

export function findDate(text: string, yearFor: YearFor): FoundDate | null {
  const span = MONTH_SPAN.exec(text);
  if (span) {
    const [, name = '', first, last, year] = span;
    if (Number(first) < 1 || Number(last) < Number(first)) return null;
    const date = isoDate(Number(year), monthNumber(name), Number(last));
    return date ? { date, index: span.index, length: span[0].length } : null;
  }
  const iso = datedSpan(text, ISO_DATE);
  if (iso) {
    const [, year = '', month = '', day = '', lastDay] = iso.end;
    const date = isoDate(Number(year), Number(month), Number(lastDay ?? day));
    return date ? { date, index: iso.index, length: iso.length } : null;
  }
  const numeric = datedSpan(text, NUMERIC_DATE);
  if (numeric) {
    const [, month = '', day = '', year = ''] = numeric.end;
    const date = unambiguousDay(Number(year), Number(month), Number(day));
    return date ? { date, index: numeric.index, length: numeric.length } : null;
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
const ISO = new RegExp(ISO_DATE.source, 'g');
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

function competitionDate(date: string | undefined): string | null {
  if (!date) return null;
  const year = Number(date.slice(0, 4));
  return year >= FIRST_MEET_YEAR && year <= LAST_MEET_YEAR ? date : null;
}

export function ontarioTemplateDate(text: string, year: number): string | null {
  const date = datedSpan(text, SLASH)?.end;
  if (!date || (Number(date[3]) !== year && Number(date[3]) !== year - 2000)) return null;
  return isoDate(year, Number(date[1]), Number(date[2]));
}

export function documentDay(text: string, year: number | null, labelled = false): string | null {
  const clean = wchHyphens(text)
    .replace(/(\d{1,2})-([A-Za-z]+)-(20\d\d)/g, '$1 $2 $3')
    .replace(/\s+/g, ' ')
    .trim();
  const matches = [...clean.matchAll(ISO)];
  const iso = matches[matches.length - 1];
  if (iso) return validDay(Number(iso[1]), Number(iso[2]), Number(iso[4] ?? iso[3]));
  if (MONTH_SPAN.test(clean)) return competitionDate(findDate(clean, () => year)?.date);
  const days = THREE_DAYS.exec(clean);
  if (days && Number(days[3]) === Number(days[2]) + 1 && Number(days[4]) === Number(days[3]) + 1) {
    const datedYear = yearOf(clean) ?? year;
    return datedYear ? validDay(datedYear, monthNumber(days[1] ?? ''), Number(days[4])) : null;
  }
  const slash = datedSpan(clean, SLASH)?.end;
  if (slash) {
    const y = Number(slash[3]);
    const fullYear = y < 100 ? 2000 + y : y;
    if (y < 100 && !labelled && fullYear !== year) return null;
    return competitionDate(unambiguousDay(fullYear, Number(slash[1]), Number(slash[2])) ?? undefined);
  }
  const dayFirst = datedSpan(clean, DAY_FIRST)?.end;
  if (dayFirst) return unambiguousDay(Number(dayFirst[3]), Number(dayFirst[1]), Number(dayFirst[2]));
  const named = datedSpan(clean, DAY_NAMED)?.end;
  if (named) {
    const name = (named[2] ?? '').toLowerCase();
    const prefix = Object.keys(QC_MONTHS).find((key) => name.startsWith(key));
    const month = prefix ? QC_MONTHS[prefix] : monthNumber(name);
    if (month) return isoDate(Number(named[3]), month, Number(named[1]));
  }
  if (labelled && DATE_SERIAL.test(clean)) return competitionDate(excelDate(Math.trunc(Number(clean))));
  const normalized = clean.replace(/([a-z]+)\s+-\s+(\d+)\s+-\s+(20\d{2})/i, '$1 $2, $3');
  return competitionDate(findDate(normalized, () => year)?.date);
}

export function printedYear(text: string, fallback: number | null): number | null {
  const season = SEASON.exec(text);
  if (season) return null;
  return yearOf(text) ?? fallback;
}

export function seasonDate(text: string, heading: string): string | null {
  const years = SEASON.exec(heading);
  if (!years || Number(years[1]) + 1 !== Number(years[2])) return null;
  return competitionDate(findDate(text, (month) => (month >= 9 ? Number(years[1]) : Number(years[2])))?.date);
}
