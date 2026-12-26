import { YEAR_NAMED, yearOf } from './dates';
import { groupBy } from './groupBy';
import { countedRowKey, type CountedRow } from './lifterKeys';
import { compareBytes } from './sort';

export type AttendanceFacts = {
  meet: string;
  titles: string[];
  results: readonly (CountedRow & { name: string; date: string })[];
  registrations: number;
  scheduled: { startDate: string; endDate: string; status: string } | null;
};

export type Attendance = {
  meet: string;
  lifters: number;
  registrations: number;
  first_date: string | null;
  last_date: string | null;
  start_date: string | null;
  end_date: string | null;
  status: string | null;
  results_titles: string[];
};

export type YearAttendance = Attendance & { year: string | null };

export function attendanceOf({ meet, titles, results, registrations, scheduled }: AttendanceFacts): Attendance {
  const dates = results.map((row) => row.date).sort(compareBytes);
  return {
    meet,
    lifters: new Set(results.map(countedRowKey)).size,
    registrations,
    first_date: dates[0] ?? null,
    last_date: dates[dates.length - 1] ?? null,
    start_date: scheduled?.startDate ?? null,
    end_date: scheduled?.endDate ?? null,
    status: scheduled?.status ?? null,
    results_titles: titles,
  };
}

const calendarYear = (date: string): string | null => /^[0-9]{4}(?=-)/.exec(date)?.[0] ?? null;

function enteredYear(scheduled: AttendanceFacts['scheduled'], held: readonly string[]): string | null {
  const [start = null, end = null] = scheduled === null ? [] : [calendarYear(scheduled.startDate), calendarYear(scheduled.endDate)];
  return held.find((year) => year === start) ?? held.find((year) => year === end) ?? start ?? held[held.length - 1] ?? null;
}

export function attendanceByYear(facts: AttendanceFacts): YearAttendance[] {
  const { meet, results, registrations, scheduled } = facts;
  const editions = [...groupBy(results, (row) => yearOf(row.date))].sort(([a], [b]) => compareBytes(a, b));
  const entered = enteredYear(scheduled, editions.map(([year]) => year));
  const held = editions.map(([year, rows]) => ({
    year,
    ...attendanceOf({
      ...facts,
      results: rows,
      registrations: year === entered ? registrations : 0,
      scheduled: year === entered ? scheduled : null,
    }),
  }));
  if (held.length > 0 && (registrations === 0 || held.some(({ year }) => year === entered))) return held;
  return [...held, { year: entered ?? YEAR_NAMED.exec(meet)?.[0] ?? null, ...attendanceOf({ ...facts, results: [], titles: held.length > 0 ? [] : facts.titles }) }];
}
