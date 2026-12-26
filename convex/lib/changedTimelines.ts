import type { QueryCtx } from '../_generated/server';
import { isAnything, isListOf, parsedAs } from './json';
import { computeTimelines, INLINE_TIMELINES, readTimelinesView, timelineCovers, type Timeline, type TimelinesView } from './meetData';
import { distinctNameKeys, normalizeName } from './names';
import { compareBytes } from './sort';
import { meetKey } from './viewKeys';
import { readViewAnyAge } from './views';

type StoredTimelines = ReturnType<typeof readTimelinesView>;

async function timelinesStoredSince(ctx: QueryCtx, meet: string, horizon: string): Promise<StoredTimelines | null> {
  const key = meetKey(meet, 'timelines');
  const view = await readViewAnyAge(ctx, key);
  if (!view || !timelineCovers(view.meta, horizon)) return null;
  const json = await view.json();
  try {
    return readTimelinesView(parsedAs(json, isListOf(isAnything), `view ${key}`));
  } catch (error) {
    console.warn(`views: could not read the stored timelines of ${meet}; building them from its whole roster`, error);
    return null;
  }
}

function holdsTimelineOfEveryName({ names, timelines }: StoredTimelines): boolean {
  const keys = distinctNameKeys(names).sort(compareBytes);
  return keys.length === timelines.length && timelines.every(([key], i) => key === keys[i]);
}

export async function storedTimelinesWithChanges(ctx: QueryCtx, meet: string, changed: readonly string[], horizon: string): Promise<TimelinesView | null> {
  if (changed.length > INLINE_TIMELINES) return null;
  const stored = await timelinesStoredSince(ctx, meet, horizon);
  if (stored === null || !holdsTimelineOfEveryName(stored)) return null;
  const storedKeys = new Set(stored.timelines.map(([key]) => key));
  if (!changed.every((key) => storedKeys.has(key))) return null;
  const changedKeys = new Set(changed);
  const changedNames = stored.names.filter((name) => changedKeys.has(normalizeName(name)));
  const rebuilt = new Map(await computeTimelines(ctx, changedNames, horizon));
  const sinceHorizon = stored.timelines.map(([key, points]): Timeline => [key, rebuilt.get(key) ?? points.filter(([date]) => date >= horizon)]);
  return [['names', stored.names], ...sinceHorizon];
}
