import { groupOf } from './json';
import { ConvexError } from 'convex/values';
import { plusYears } from './dates';
import { MAX_NAME_LIST_LEN, MAX_NAME_LEN } from './requestLimits';

export type ApiErrorData = { status: number; error: string; max?: number; code?: string };

export function apiError(status: number, error: string, extra?: { max?: number; code?: string }): ConvexError<ApiErrorData> {
  return new ConvexError({ status, error, ...extra });
}

export function requireNonEmpty(field: string, value: string | undefined | null): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw apiError(400, `${field} is required`);
  }
  return value;
}

export function requireCountUpTo(field: string, value: number, max: number): number {
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw apiError(400, `${field} must be a whole number from 1 to ${max}`, { max });
  }
  return value;
}

export function isValidIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return days !== undefined && day >= 1 && day <= days;
}

export function requireDateRange({ from, to }: { from: string; to: string }, longest: { years: number; subject: string } | null): void {
  if (!isValidIsoDate(from)) throw apiError(400, 'from must be a valid YYYY-MM-DD date');
  if (!isValidIsoDate(to)) throw apiError(400, 'to must be a valid YYYY-MM-DD date');
  if (to < from) throw apiError(400, 'to must not be before from');
  if (longest !== null && to >= plusYears(from, longest.years)) throw apiError(400, `${longest.subject} at most ${longest.years} years: narrow the range`);
}

export function paddedMeetDate(value: string): string | null {
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(value.trim());
  return match && `${groupOf(match, 1)}-${groupOf(match, 2).padStart(2, '0')}-${groupOf(match, 3).padStart(2, '0')}`;
}

export function canonicalMeetDate(value: string): string | null {
  const date = paddedMeetDate(value);
  return date !== null && isValidIsoDate(date) ? date : null;
}

export function isKnownTimeZone(timeZone: string): boolean {
  if (!timeZone.trim()) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

const IANA_ZONE_NAME = /^(?:UTC|[A-Z][A-Za-z]*(?:\/[A-Z][A-Za-z0-9_+-]*)+)$/;

export function isMeetTimeZone(timeZone: string): boolean {
  return IANA_ZONE_NAME.test(timeZone) && isKnownTimeZone(timeZone);
}

export function requireIsoDate(field: string, value: string | undefined): void {
  if (value !== undefined && !isValidIsoDate(value)) {
    throw apiError(400, `${field} must be a valid YYYY-MM-DD date`);
  }
}

export function requirePresentIsoDate(field: string, value: string | undefined): string {
  if (value === undefined) throw apiError(400, `${field} is required`);
  requireIsoDate(field, value);
  return value;
}


export function requireTextList(field: string, values: readonly string[], maxItems: number): void {
  if (values.length === 0) throw apiError(400, `${field} is required`);
  if (values.length > maxItems) throw apiError(400, `${field} exceeds the ${maxItems}-item limit`);
  const encoder = new TextEncoder();
  for (const value of values) {
    if (value.trim() === '') throw apiError(400, `${field} must not hold a blank value`);
    if (encoder.encode(value).length > MAX_NAME_LEN) throw apiError(400, `each of ${field} must be at most ${MAX_NAME_LEN} bytes`);
  }
}

export function requireNameList(names: readonly string[]): void {
  requireNonEmpty('names', names[0] ?? '');
  if (names.length > MAX_NAME_LIST_LEN) {
    throw apiError(400, `names exceeds the ${MAX_NAME_LIST_LEN}-name limit`);
  }
  const encoder = new TextEncoder();
  if (names.some((name) => encoder.encode(name).length > MAX_NAME_LEN)) {
    throw apiError(400, `each name must be at most ${MAX_NAME_LEN} bytes`);
  }
}
