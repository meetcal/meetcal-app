import { DAY_MS } from './dates';

export type Schedule = { minute: number; hour: number | null; weekday: number | null };

export function parseSchedule(schedule: string): Schedule {
  const fields = schedule.trim().split(/\s+/);
  const [minute = '', hour = '', day = '', month = '', weekday = ''] = fields;
  const number = /^\d{1,2}$/;
  const weekly = number.test(weekday);
  if (
    fields.length !== 5 ||
    day !== '*' ||
    month !== '*' ||
    !(weekday === '*' || weekly) ||
    !number.test(minute) ||
    !(hour === '*' ? !weekly : number.test(hour))
  ) {
    throw new Error(`unsupported schedule "${schedule}": only "M H * * D", "M H * * *" and "M * * * *" are handled`);
  }
  const m = Number(minute);
  const h = hour === '*' ? null : Number(hour);
  const d = weekly ? Number(weekday) : null;
  if (m > 59 || (h !== null && h > 23) || (d !== null && d > 6)) throw new Error(`out-of-range schedule "${schedule}"`);
  return { minute: m, hour: h, weekday: d };
}

export function lastScheduled(schedule: string, now: number): number {
  const { minute, hour, weekday } = parseSchedule(schedule);
  const at = new Date(now);
  at.setUTCSeconds(0, 0);
  at.setUTCMinutes(minute);
  if (hour === null) {
    if (at.getTime() > now) at.setUTCHours(at.getUTCHours() - 1);
    return at.getTime();
  }
  at.setUTCHours(hour);
  if (weekday === null) {
    if (at.getTime() > now) at.setUTCDate(at.getUTCDate() - 1);
    return at.getTime();
  }
  const daysBack = (at.getUTCDay() - weekday + 7) % 7;
  const candidate = at.getTime() - daysBack * DAY_MS;
  return candidate > now ? candidate - 7 * DAY_MS : candidate;
}
