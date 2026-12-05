import { MINUTES_PER_DAY, minutesOfClock, type BuilderOptions } from './scheduleBuilderOptions';

export function interleave<T>(lists: readonly T[][]): T[] {
  const out: T[] = [];
  const longest = Math.max(0, ...lists.map((list) => list.length));
  for (let i = 0; i < longest; i++) {
    for (const list of lists) {
      const item = list[i];
      if (item !== undefined) out.push(item);
    }
  }
  return out;
}


export function slotsThatFit(firstStart: number, options: Pick<BuilderOptions, 'sessionMinutes' | 'breakMinutes'>): number {
  const last = MINUTES_PER_DAY - options.sessionMinutes;
  if (firstStart > last) return 0;
  return Math.floor((last - firstStart) / (options.sessionMinutes + options.breakMinutes)) + 1;
}

export type Placement = { day: number; index: number } | null;

function placeSlots(segmentSlots: readonly number[], capacityOfDay: (day: number) => number, dayCount: number): Placement[] {
  const placements: Placement[] = [];
  let day = 0;
  let used = 0;
  segmentSlots.forEach((slots, segment) => {
    if (segment > 0 && used > 0) {
      day++;
      used = 0;
    }
    for (let i = 0; i < slots; i++) {
      while (day < dayCount && used >= capacityOfDay(day)) {
        day++;
        used = 0;
      }
      if (day >= dayCount) {
        placements.push(null);
        continue;
      }
      placements.push({ day, index: used });
      used++;
    }
  });
  return placements;
}

export function layoutSlots(segmentSlots: readonly number[], options: BuilderOptions): Placement[] {
  const fits = options.days.map((day) => slotsThatFit(minutesOfClock(day.firstStart) ?? 0, options));
  const total = segmentSlots.reduce((sum, n) => sum + n, 0);
  if (options.maxSessionsPerDay !== null) {
    const cap = options.maxSessionsPerDay;
    return placeSlots(segmentSlots, (day) => Math.min(cap, fits[day] ?? 0), options.days.length);
  }
  const placeWithCap = (cap: number) => placeSlots(segmentSlots, (day) => Math.min(cap, fits[day] ?? 0), options.days.length);
  const placesAll = (placements: readonly Placement[]) => placements.every((p) => p !== null);
  let low = Math.max(1, Math.ceil(total / options.days.length));
  let high = Math.max(low, ...fits);
  const widest = placeWithCap(high);
  if (!placesAll(widest)) return widest;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (placesAll(placeWithCap(middle))) high = middle;
    else low = middle + 1;
  }
  return placeWithCap(low);
}
