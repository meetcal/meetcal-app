'use node';

import * as Effect from 'effect/Effect';
import { v } from 'convex/values';
import { internalAction, type ActionCtx } from '../_generated/server';
import { internal } from '../_generated/api';
import { requested } from './lib/http';
import { fetchPageText } from './lib/incompleteChain';
import { parsing, runScraper, SourceUnreadable, storing } from './lib/sourceError';
import { EVENTS_URL, parseUsamwEvents, type UsamwEvent } from './parse/usamwEvents';
import { sourcesFailed, type SourceFailure } from '../lib/cronAlerts';
import { renamedMeetMessage } from './parse/meets';

type RunResult = {
  events: UsamwEvent[];
  inserted: string[];
  updated: string[];
  unchanged: string[];
  ambiguous: string[];
  renamed: string[];
  ambiguousEvents: { event: string; meets: string[] }[];
  renamedEvents: { event: string; storedAs: string }[];
};
type SyncResult = Omit<RunResult, 'events'>;

export function usamwEventFailures(result: Pick<SyncResult, 'ambiguousEvents' | 'renamedEvents'>): SourceFailure[] {
  return [
    ...result.ambiguousEvents.map(({ event, meets }) => ({
      source: `event ${event}`,
      error: `matches more than one meet, not updated: ${event}: ${meets.join(' / ')}`,
    })),
    ...result.renamedEvents.map(({ event, storedAs }) => ({ source: `meet ${event}`, error: renamedMeetMessage(event, storedAs) })),
  ];
}

const syncEvents = Effect.fnUntraced(function* (ctx: ActionCtx, dryRun: boolean | undefined) {
  const page = yield* requested(() => fetchPageText(EVENTS_URL, 45_000));
  const events = yield* parsing(() => parseUsamwEvents(page));
  if (events.length === 0) return yield* new SourceUnreadable({ message: 'usamw events: parsed 0 events' });
  for (const event of events) if (event.timeZone === undefined) console.warn(`usamw events: no time zone for ${event.name} (${event.venueCity}, ${event.venueState})`);
  if (dryRun) return { events, inserted: [], updated: [], unchanged: [], ambiguous: [], renamed: [], ambiguousEvents: [], renamedEvents: [] };
  const result = yield* storing((): Promise<SyncResult> => ctx.runMutation(internal.ingest.syncUsamwEvents, { events }));
  const failures = usamwEventFailures(result);
  if (failures.length) return yield* Effect.fail(sourcesFailed('usamw events', failures));
  return { events, ...result };
});

export const run = internalAction({
  args: { dryRun: v.optional(v.boolean()) },
  handler: async (ctx, { dryRun }): Promise<RunResult> => await runScraper(syncEvents(ctx, dryRun)),
});
