'use node';

import * as Effect from 'effect/Effect';
import { v } from 'convex/values';
import { internalAction, type ActionCtx } from '../_generated/server';
import { internal } from '../_generated/api';
import { requested, SLOW_SITE_TIMEOUT_MS } from './lib/http';
import { fetchPageText } from './lib/incompleteChain';
import { parsing, runScraper, SourceUnreadable, storing } from './lib/sourceError';
import { EVENTS_URL, parseUsamwEvents, type UndatedEvent, type UsamwEvent } from './parse/usamwEvents';
import { sourcesFailed, type SourceFailure } from '../lib/cronAlerts';
import { renamedMeetMessage } from './parse/meets';

type RunResult = {
  events: UsamwEvent[];
  undated: UndatedEvent[];
  inserted: string[];
  updated: string[];
  unchanged: string[];
  ambiguous: string[];
  renamed: string[];
  ambiguousEvents: { event: string; meets: string[] }[];
  renamedEvents: { event: string; storedAs: string }[];
};
type SyncResult = Omit<RunResult, 'events' | 'undated'>;

export function usamwEventFailures(result: Pick<RunResult, 'ambiguousEvents' | 'renamedEvents' | 'undated'>): SourceFailure[] {
  return [
    ...result.ambiguousEvents.map(({ event, meets }) => ({
      source: `event ${event}`,
      error: `${meets.length > 1 ? 'matches more than one meet' : 'may share its days with the meet of an event whose dates could not be read'}, not updated: ${event}: ${meets.join(' / ')}`,
    })),
    ...result.renamedEvents.map(({ event, storedAs }) => ({ source: `meet ${event}`, error: renamedMeetMessage(event, storedAs) })),
    ...result.undated.map(({ name }) => ({ source: `event ${name}`, error: `dates could not be read, not updated: ${name}` })),
  ];
}

const syncEvents = Effect.fnUntraced(function* (ctx: ActionCtx, dryRun: boolean | undefined) {
  const page = yield* requested(() => fetchPageText(EVENTS_URL, { timeoutMs: SLOW_SITE_TIMEOUT_MS }));
  const { events, undated } = yield* parsing(() => parseUsamwEvents(page));
  if (events.length === 0) return yield* new SourceUnreadable({ message: 'usamw events: parsed 0 events' });
  for (const event of events) if (event.timeZone === undefined) console.warn(`usamw events: no time zone for ${event.name} (${event.venueCity}, ${event.venueState})`);
  if (dryRun) return { events, undated, inserted: [], updated: [], unchanged: [], ambiguous: [], renamed: [], ambiguousEvents: [], renamedEvents: [] };
  const result = yield* storing((): Promise<SyncResult> => ctx.runMutation(internal.ingest.syncUsamwEvents, { events, undated }));
  const failures = usamwEventFailures({ ...result, undated });
  if (failures.length) return yield* Effect.fail(sourcesFailed('usamw events', failures));
  return { events, undated, ...result };
});

export const run = internalAction({
  args: { dryRun: v.optional(v.boolean()) },
  handler: async (ctx, { dryRun }): Promise<RunResult> => await runScraper(syncEvents(ctx, dryRun)),
});
