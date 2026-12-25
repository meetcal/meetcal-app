import { yearOf } from './dates';
import { countedRowKey, type CountedRow } from './lifterKeys';
import { compareBytes } from './sort';

export type AttendanceFacts = {
  meet: string;
  titles: string[];
  results: readonly (CountedRow & { name: string; date: string })[];
  registrations: number;
  scheduled: { startDate: string; endDate: string; status: string } | null;
  lacksItsSponsor: boolean;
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

const yearNamedIn = (meet: string): string | null =>
  meet.split(/[^0-9]+/).find((digits) => digits.length === 4 && digits >= '1950' && digits <= '2100') ?? null;

const calendarYear = (date: string): string | null => /^[0-9]{4}(?=-)/.exec(date)?.[0] ?? null;

function enteredYear(scheduled: AttendanceFacts['scheduled'], held: readonly string[]): string | null {
  const [start = null, end = null] = scheduled === null ? [] : [calendarYear(scheduled.startDate), calendarYear(scheduled.endDate)];
  return held.find((year) => year === start) ?? held.find((year) => year === end) ?? start ?? held.at(-1) ?? null;
}

export function attendanceByYear(facts: AttendanceFacts): YearAttendance[] {
  const { meet, results, registrations, scheduled, lacksItsSponsor } = facts;
  if (lacksItsSponsor) return [];
  const years = [...new Set(results.map((row) => yearOf(row.date)))].sort(compareBytes);
  const entered = enteredYear(scheduled, years);
  const held = years.map((year) => ({
    year,
    ...attendanceOf({
      ...facts,
      results: results.filter((row) => yearOf(row.date) === year),
      registrations: year === entered ? registrations : 0,
      scheduled: year === entered ? scheduled : null,
    }),
  }));
  if (held.length > 0 && (registrations === 0 || (entered !== null && years.includes(entered)))) return held;
  return [...held, { year: entered ?? yearNamedIn(meet), ...attendanceOf({ ...facts, results: [], titles: held.length > 0 ? [] : facts.titles }) }];
}
