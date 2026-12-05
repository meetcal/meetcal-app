import * as fc from 'fast-check';

import { hostileStringArb } from '@/test-support/arbitraries';
import {
  instantArb,
  meetTimeZoneArb,
  MS_PER_MINUTE,
  naiveMinutes,
  oracleOffsetMinutes,
  outOfRangeClockArb,
  parsedClockArb,
  readWallClock,
  zonedWallClockArb,
  wallClockExists,
  type WallClock,
} from '@/test-support/time-arbitraries';
import { convertZonedLocalToUTC, getOffsetMinutesAtInstant, parseClockTime } from '@/utils/timezone';

function wallClockString({ hour, minute }: WallClock): string {
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

function sameWallClock(a: WallClock, b: WallClock): boolean {
  return a.date === b.date && a.hour === b.hour && a.minute === b.minute;
}

const OVERLAP_STEPS_MINUTES = [15, 30, 45, 60, 90, 120, 180, 420];

const MAX_GAP_MINUTES = 24 * 60;

describe('convertZonedLocalToUTC', () => {
  it('reads back as the same meet-local wall clock, with the earlier instant in a fall-back overlap', () => {
    fc.assert(
      fc.property(zonedWallClockArb, ({ timeZone, ...wall }) => {
        fc.pre(wallClockExists(timeZone, wall));
        const instant = convertZonedLocalToUTC(wall.date, wallClockString(wall), timeZone);

        expect(instant.getTime() % MS_PER_MINUTE).toBe(0);
        expect(readWallClock(timeZone, instant)).toMatchObject(wall);
        for (const step of OVERLAP_STEPS_MINUTES) {
          expect(sameWallClock(readWallClock(timeZone, instant.getTime() - step * MS_PER_MINUTE), wall)).toBe(false);
        }
      }),
    );
  });

  it('moves a wall clock in a spring-forward gap later by exactly the gap', () => {
    fc.assert(
      fc.property(zonedWallClockArb, ({ timeZone, ...wall }) => {
        fc.pre(!wallClockExists(timeZone, wall));
        const instant = convertZonedLocalToUTC(wall.date, wallClockString(wall), timeZone);
        const shiftMinutes = naiveMinutes(readWallClock(timeZone, instant)) - naiveMinutes(wall);

        expect(shiftMinutes).toBeGreaterThan(0);
        expect(shiftMinutes).toBeLessThanOrEqual(MAX_GAP_MINUTES);
        const gapMinutes =
          oracleOffsetMinutes(timeZone, instant) -
          oracleOffsetMinutes(timeZone, instant.getTime() - (shiftMinutes + 1) * MS_PER_MINUTE);
        expect(shiftMinutes).toBe(gapMinutes);
      }),
      { numRuns: Math.max(fc.readConfigureGlobal().numRuns ?? 100, 100) },
    );
  });

  it('resolves a real Chatham time on its spring-forward day', () => {
    expect(convertZonedLocalToUTC('2026-09-27', '02:00', 'Pacific/Chatham').toISOString()).toBe(
      '2026-09-26T13:15:00.000Z',
    );
  });

  it('moves an Auckland spring-forward gap time later, not earlier', () => {
    const instant = convertZonedLocalToUTC('2026-09-27', '02:30', 'Pacific/Auckland');
    expect(readWallClock('Pacific/Auckland', instant)).toMatchObject({ date: '2026-09-27', hour: 3, minute: 30 });
  });

  it('moves a time on the day Kiritimati skipped to the same time the next day', () => {
    const instant = convertZonedLocalToUTC('1994-12-31', '00:00', 'Pacific/Kiritimati');
    expect(instant.toISOString()).toBe('1994-12-31T10:00:00.000Z');
    expect(readWallClock('Pacific/Kiritimati', instant)).toMatchObject({ date: '1995-01-01', hour: 0, minute: 0 });
  });

  it('takes the earlier Auckland fall-back reading, as in US zones', () => {
    expect(convertZonedLocalToUTC('2026-04-05', '02:30', 'Pacific/Auckland').toISOString()).toBe(
      '2026-04-04T13:30:00.000Z',
    );
  });
});

describe('getOffsetMinutesAtInstant', () => {
  it('is a whole number of quarter hours within UTC-12..UTC+14 and matches the zone at that instant', () => {
    fc.assert(
      fc.property(meetTimeZoneArb, instantArb, (timeZone, instant) => {
        const offset = getOffsetMinutesAtInstant(timeZone, instant);

        expect(Number.isInteger(offset)).toBe(true);
        expect(Math.abs(offset % 15)).toBe(0);
        expect(offset).toBeGreaterThanOrEqual(-12 * 60);
        expect(offset).toBeLessThanOrEqual(14 * 60);
        expect(offset).toBe(oracleOffsetMinutes(timeZone, instant));
      }),
    );
  });

  it('ignores the seconds of the instant (shrunk counterexample)', () => {
    expect(getOffsetMinutesAtInstant('UTC', new Date('2026-01-01T12:00:30Z'))).toBe(0);
    expect(getOffsetMinutesAtInstant('America/New_York', new Date('2026-01-01T12:00:59.999Z'))).toBe(-300);
  });
});

describe('parseClockTime', () => {
  it('accepts every way a valid time is written and returns the time it names', () => {
    fc.assert(
      fc.property(parsedClockArb, ({ text, hour, minute }) => {
        expect(parseClockTime(text)).toEqual({ hour, minute });
      }),
    );
  });

  it('rejects a clock with any field out of range', () => {
    fc.assert(
      fc.property(outOfRangeClockArb, (text) => {
        expect(() => parseClockTime(text)).toThrow('Invalid time');
      }),
    );
  });

  it('rejects out-of-range seconds in the 12-hour form (shrunk counterexample)', () => {
    for (const text of ['12:00:60 PM', '1:00:99 PM']) {
      expect(() => parseClockTime(text)).toThrow('Invalid time');
    }
  });

  it('either rejects arbitrary input or returns an in-range time', () => {
    fc.assert(
      fc.property(hostileStringArb, (text) => {
        let parsed: { hour: number; minute: number };
        try {
          parsed = parseClockTime(text);
        } catch (error) {
          expect((error as Error).message).toMatch(/^Invalid time/);
          return;
        }
        expect(Number.isInteger(parsed.hour) && parsed.hour >= 0 && parsed.hour <= 23).toBe(true);
        expect(Number.isInteger(parsed.minute) && parsed.minute >= 0 && parsed.minute <= 59).toBe(true);
      }),
    );
  });
});
