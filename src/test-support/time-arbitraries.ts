import * as fc from 'fast-check';

import { isoCalendarDateArb, timeZoneArb } from '@/test-support/arbitraries';

export const MS_PER_MINUTE = 60_000;
export const MS_PER_HOUR = 60 * MS_PER_MINUTE;
const MS_PER_DAY = 24 * MS_PER_HOUR;

const MIN_INSTANT_MS = Date.UTC(1990, 0, 1);
const MAX_INSTANT_MS = Date.UTC(2040, 11, 31, 23, 59, 59, 999);

const US_MEET_TIME_ZONES = [
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Phoenix',
  'America/Los_Angeles',
  'America/Anchorage',
  'Pacific/Honolulu',
  'America/Puerto_Rico',
] as const;

const DST_CHANGE_INSTANTS_MS = [
  Date.UTC(2025, 2, 9, 7),
  Date.UTC(2025, 10, 2, 6),
  Date.UTC(2026, 2, 8, 7),
  Date.UTC(2026, 2, 8, 10),
  Date.UTC(2026, 10, 1, 6),
  Date.UTC(2026, 10, 1, 9),
  Date.UTC(2027, 2, 14, 7),
  Date.UTC(2027, 10, 7, 6),
  Date.UTC(2026, 3, 4, 15),
  Date.UTC(2026, 3, 4, 14),
] as const;

const uniformInstantArb = fc
  .integer({ min: MIN_INSTANT_MS, max: MAX_INSTANT_MS })
  .map((ms) => new Date(ms));

const nearDstChangeArb = fc
  .tuple(fc.constantFrom(...DST_CHANGE_INSTANTS_MS), fc.integer({ min: -2 * MS_PER_DAY, max: 2 * MS_PER_DAY }))
  .map(([change, delta]) => new Date(change + delta));

export const instantArb: fc.Arbitrary<Date> = fc.oneof(
  { weight: 2, arbitrary: uniformInstantArb },
  { weight: 1, arbitrary: nearDstChangeArb },
);

export const meetTimeZoneArb: fc.Arbitrary<string> = fc.oneof(
  { weight: 2, arbitrary: fc.constantFrom(...US_MEET_TIME_ZONES) },
  { weight: 1, arbitrary: timeZoneArb },
);

export type WallClock = { date: string; hour: number; minute: number };

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

const nearDstWallClockArb: fc.Arbitrary<{ timeZone: string } & WallClock> = fc
  .record({
    pick: fc.constantFrom(
      { timeZone: 'America/New_York', date: '2026-03-08' },
      { timeZone: 'America/New_York', date: '2026-11-01' },
      { timeZone: 'America/Chicago', date: '2025-03-09' },
      { timeZone: 'America/Denver', date: '2027-11-07' },
      { timeZone: 'America/Los_Angeles', date: '2026-03-08' },
      { timeZone: 'America/Los_Angeles', date: '2026-11-01' },
      { timeZone: 'Australia/Lord_Howe', date: '2026-04-05' },
      { timeZone: 'Australia/Lord_Howe', date: '2026-10-04' },
      { timeZone: 'Pacific/Chatham', date: '2026-04-05' },
      { timeZone: 'Pacific/Chatham', date: '2026-09-27' },
      { timeZone: 'Pacific/Auckland', date: '2026-04-05' },
      { timeZone: 'Pacific/Auckland', date: '2026-09-27' },
      { timeZone: 'Europe/London', date: '2026-03-29' },
      { timeZone: 'Europe/London', date: '2026-10-25' },
      { timeZone: 'America/Santiago', date: '2026-09-06' },
    ),
    hour: fc.integer({ min: 0, max: 4 }),
    minute: fc.integer({ min: 0, max: 59 }),
  })
  .map(({ pick, hour, minute }) => ({ ...pick, hour, minute }));

export const zonedWallClockArb: fc.Arbitrary<{ timeZone: string } & WallClock> = fc.oneof(
  {
    weight: 2,
    arbitrary: fc.record({
      timeZone: meetTimeZoneArb,
      date: isoCalendarDateArb,
      hour: fc.integer({ min: 0, max: 23 }),
      minute: fc.integer({ min: 0, max: 59 }),
    }),
  },
  { weight: 1, arbitrary: nearDstWallClockArb },
);

export function clockStringArb(hour: number, minute: number): fc.Arbitrary<string> {
  const twelveHour = hour % 12 || 12;
  const meridiem = hour >= 12 ? 'PM' : 'AM';
  return fc
    .record({
      style: fc.constantFrom('24', '12'),
      padHour: fc.boolean(),
      seconds: fc.option(fc.integer({ min: 0, max: 59 }), { nil: undefined }),
      space: fc.constantFrom(' ', '', '  '),
      lower: fc.boolean(),
      surround: fc.constantFrom('', ' ', '\t'),
    })
    .map(({ style, padHour, seconds, space, lower, surround }) => {
      const secondsPart = seconds === undefined ? '' : `:${pad(seconds)}`;
      const body =
        style === '24'
          ? `${padHour ? pad(hour) : hour}:${pad(minute)}${secondsPart}`
          : `${twelveHour}:${pad(minute)}${secondsPart}${space}${lower ? meridiem.toLowerCase() : meridiem}`;
      return `${surround}${body}${surround}`;
    });
}

export const parsedClockArb: fc.Arbitrary<{ text: string; hour: number; minute: number }> = fc
  .record({ hour: fc.integer({ min: 0, max: 23 }), minute: fc.integer({ min: 0, max: 59 }) })
  .chain(({ hour, minute }) => clockStringArb(hour, minute).map((text) => ({ text, hour, minute })));

export const outOfRangeClockArb: fc.Arbitrary<string> = fc.oneof(
  fc
    .record({ hour: fc.oneof(fc.constant(0), fc.integer({ min: 13, max: 99 })), minute: fc.integer({ min: 0, max: 59 }) })
    .map(({ hour, minute }) => `${hour}:${pad(minute)} PM`),
  fc
    .record({ hour: fc.integer({ min: 24, max: 99 }), minute: fc.integer({ min: 0, max: 59 }) })
    .map(({ hour, minute }) => `${hour}:${pad(minute)}`),
  fc
    .record({
      hour: fc.integer({ min: 0, max: 23 }),
      minute: fc.integer({ min: 60, max: 99 }),
      twelve: fc.boolean(),
    })
    .map(({ hour, minute, twelve }) =>
      twelve ? `${hour % 12 || 12}:${minute} AM` : `${pad(hour)}:${minute}`,
    ),
  fc
    .record({
      hour: fc.integer({ min: 0, max: 23 }),
      minute: fc.integer({ min: 0, max: 59 }),
      second: fc.integer({ min: 60, max: 99 }),
      twelve: fc.boolean(),
    })
    .map(({ hour, minute, second, twelve }) =>
      twelve ? `${hour % 12 || 12}:${pad(minute)}:${second} PM` : `${pad(hour)}:${pad(minute)}:${second}`,
    ),
);

type ZonedReading = WallClock & { second: number };

const ORACLE_FORMATTERS = new Map<string, Intl.DateTimeFormat>();

function oracleFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = ORACLE_FORMATTERS.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    ORACLE_FORMATTERS.set(timeZone, formatter);
  }
  return formatter;
}

export function readWallClock(timeZone: string, instant: Date | number): ZonedReading {
  const parts = oracleFormatter(timeZone).formatToParts(instant);
  const read = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value);
  return {
    date: `${String(read('year')).padStart(4, '0')}-${pad(read('month'))}-${pad(read('day'))}`,
    hour: read('hour'),
    minute: read('minute'),
    second: read('second'),
  };
}

export function meetLocalDate(timeZone: string, instant: Date | number): string {
  return readWallClock(timeZone, instant).date;
}

export function calendarDateParts(date: string): { year: number; month: number; day: number } {
  const midnight = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(midnight.getTime())) {
    throw new Error(`Expected a YYYY-MM-DD date, got ${JSON.stringify(date)}`);
  }
  return { year: midnight.getUTCFullYear(), month: midnight.getUTCMonth() + 1, day: midnight.getUTCDate() };
}

export function naiveMinutes({ date, hour, minute }: WallClock): number {
  const { year, month, day } = calendarDateParts(date);
  return Date.UTC(year, month - 1, day, hour, minute) / MS_PER_MINUTE;
}

export function oracleOffsetMinutes(timeZone: string, instant: Date | number): number {
  const ms = typeof instant === 'number' ? instant : instant.getTime();
  const wholeSecond = Math.floor(ms / 1000) * 1000;
  const reading = readWallClock(timeZone, wholeSecond);
  const localMs = naiveMinutes(reading) * MS_PER_MINUTE + reading.second * 1000;
  return (localMs - wholeSecond) / MS_PER_MINUTE;
}

export function addCalendarDays(date: string, days: number): string {
  const { year, month, day } = calendarDateParts(date);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

function sameWallClock(a: WallClock, b: WallClock): boolean {
  return a.date === b.date && a.hour === b.hour && a.minute === b.minute;
}

export function wallClockExists(timeZone: string, wall: WallClock): boolean {
  const naiveMs = naiveMinutes(wall) * MS_PER_MINUTE;
  const offsets = new Set<number>();
  for (let hours = -24; hours <= 24; hours += 3) {
    offsets.add(oracleOffsetMinutes(timeZone, naiveMs + hours * MS_PER_HOUR));
  }
  return [...offsets].some((offset) =>
    sameWallClock(readWallClock(timeZone, naiveMs - offset * MS_PER_MINUTE), wall),
  );
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function calendarDateTitle(date: string): string {
  const { year, month, day } = calendarDateParts(date);
  const daysSinceEpoch = Date.UTC(year, month - 1, day) / MS_PER_DAY;
  const weekday = WEEKDAYS[(((daysSinceEpoch + 4) % 7) + 7) % 7];
  return `${weekday}, ${MONTHS[month - 1]} ${day}`;
}

export function oracleUtcCalendarDate(instant: Date | number): string {
  return new Date(instant).toISOString().slice(0, 10);
}

export const isoDateSuffixArb: fc.Arbitrary<string> = fc.constantFrom(
  '',
  'T00:00:00',
  'T23:59:59',
  'T12:00:00Z',
  'T00:00:00.000Z',
  'T23:30:00-07:00',
);
