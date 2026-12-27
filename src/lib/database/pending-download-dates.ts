import * as Effect from 'effect/Effect';

import type { Meet } from '@/data/types/meet';

const pending = new Map<string, { users: number; endDate?: string }>();
const unwritten = new Map<string, string>();

export const trackingDownloadDates = (names: readonly string[], initial?: ReadonlyMap<string, string> | null) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      for (const name of names) {
        const entry = pending.get(name);
        if (entry) entry.users += 1;
        else pending.set(name, { users: 1, endDate: initial?.get(name) ?? unwritten.get(name) });
      }
    }),
    () => Effect.sync(() => {
      for (const name of names) {
        const entry = pending.get(name);
        if (!entry) continue;
        entry.users -= 1;
        if (entry.users === 0) pending.delete(name);
      }
    }),
  );

export function observeDownloadDates(meets: readonly Meet[]) {
  if (!pending.size && !unwritten.size) return;
  for (const { name, dates } of meets) {
    const entry = pending.get(name);
    if (entry) entry.endDate = dates.end;
    if (unwritten.has(name)) unwritten.set(name, dates.end);
  }
}

export const datesStillToSave = (meets: readonly Meet[]) => Effect.sync(() => {
  for (const { name, dates } of meets) unwritten.set(name, dates.end);
});

export const datesSettled = (meet?: string) => Effect.sync(() => {
  if (meet === undefined) unwritten.clear();
  else unwritten.delete(meet);
});

export const latestListedEnd = (meet: string, live: ReadonlyMap<string, string> | null | undefined) =>
  live?.get(meet) ?? pending.get(meet)?.endDate ?? unwritten.get(meet);
