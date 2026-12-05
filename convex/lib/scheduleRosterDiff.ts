import { hasNoMemberId } from './memberIds';
import { normalizeName } from './names';
import { foldedNameAndGender, hasSession } from './roster';
import { compareBytes } from './sort';
import {
  BUILDER_LIMITS,
  MAX_BUILDER_DAYS,
  MAX_BUILDER_PLATFORMS,
  MINUTES_PER_DAY,
  WEIGH_IN_MINUTES,
  defaultBuilderOptions,
  minutesOfStoredClock,
  storedClockOf,
  type BuilderOptions,
} from './scheduleBuilderOptions';
import {
  athleteKey,
  athleteKeyOf,
  type BuilderEntrant,
  type PublishedBase,
  type PublishedBuild,
  type PublishedRow,
  type RosterAthlete,
  type Sport80Entrant,
} from './scheduleBuilderTypes';

export type Sport80Diff = { added: Sport80Entrant[]; withdrawnIds: ReadonlySet<string> };

const NO_SPORT80_DIFF: Sport80Diff = { added: [], withdrawnIds: new Set() };

export function addTo<Value>(map: Map<string, Value[]>, key: string, value: Value): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

export function sport80Diff(base: PublishedBase): Sport80Diff {
  if (base.sport80 === null) return NO_SPORT80_DIFF;
  const scheduled = base.roster.filter(hasSession);
  const byIdentity = new Map<string, RosterAthlete[]>();
  const byNameAndGender = new Map<string, RosterAthlete[]>();
  for (const athlete of scheduled) {
    const folded = normalizeName(athlete.name);
    addTo(byIdentity, athleteKeyOf(athlete.memberId, folded), athlete);
    addTo(byNameAndGender, foldedNameAndGender(folded, athlete.gender), athlete);
  }
  const listed = new Set<string>();
  const notByIdentity: { entrant: Sport80Entrant; folded: string }[] = [];
  for (const entrant of base.sport80) {
    const folded = normalizeName(entrant.name);
    const same = byIdentity.get(athleteKeyOf(entrant.memberId, folded)) ?? [];
    for (const athlete of same) listed.add(athlete._id);
    if (same.length === 0) notByIdentity.push({ entrant, folded });
  }
  const added = notByIdentity
    .filter(({ entrant, folded }) => {
      const same = (byNameAndGender.get(foldedNameAndGender(folded, entrant.gender)) ?? []).filter(
        (athlete) => !listed.has(athlete._id) && (hasNoMemberId(athlete.memberId) || hasNoMemberId(entrant.memberId)),
      );
      for (const athlete of same) listed.add(athlete._id);
      return same.length === 0;
    })
    .map(({ entrant }) => entrant);
  return { added, withdrawnIds: new Set(scheduled.filter((athlete) => !listed.has(athlete._id) && !athlete.adaptive).map((athlete) => athlete._id)) };
}

export const rosterEntrant = (athlete: RosterAthlete): BuilderEntrant => ({ ...athlete, rosterId: athlete._id });

export function scratchEntrants(base: PublishedBase, diff: Sport80Diff): BuilderEntrant[] {
  const startList = base.roster.filter((athlete) => hasSession(athlete) && !diff.withdrawnIds.has(athlete._id));
  return [...startList.map(rosterEntrant), ...diff.added];
}

export function publishedPlatforms(base: Pick<PublishedBase, 'rows' | 'roster'>): Set<string> {
  const fromRoster = base.roster.filter(hasSession).map((athlete) => (athlete.sessionPlatform ?? '').trim());
  return new Set([...base.rows.map((row) => row.platform.trim()), ...fromRoster].filter((platform) => platform !== ''));
}


export type RosterRemoval = { id: string; name: string };

export type RosterChanges = { add: readonly Sport80Entrant[]; remove: readonly RosterRemoval[] };

export const NO_ROSTER_CHANGES: RosterChanges = { add: [], remove: [] };

export function rosterChangesOf(diff: Sport80Diff, build: PublishedBuild): RosterChanges {
  const unplaced = new Set(build.unplaced.map((athlete) => athlete.key));
  return {
    add: diff.added.filter((entrant) => !unplaced.has(athleteKey(entrant))),
    remove: build.removed.flatMap((athlete) => (athlete.rosterId === undefined ? [] : [{ id: athlete.rosterId, name: athlete.name }])),
  };
}

export function scratchRosterChanges(base: PublishedBase, diff: Sport80Diff): RosterChanges {
  return { add: diff.added, remove: base.roster.filter((athlete) => diff.withdrawnIds.has(athlete._id)).map((athlete) => ({ id: athlete._id, name: athlete.name })) };
}

export function unlistedRemovals(build: PublishedBuild): string[] {
  return build.removed.filter((athlete) => !athlete.withdrawn).map((athlete) => athlete.name);
}

function publishedSessionMinutes(rows: readonly PublishedRow[], fallback: number): number {
  const firstStarts = new Map<string, { lane: string; start: number }>();
  for (const row of rows) {
    const start = minutesOfStoredClock(row.startTime);
    if (row.date === '' || start === null) continue;
    const lane = `${row.date}|${row.platform.trim().toLowerCase()}`;
    const key = `${lane}|${row.sessionId}`;
    const first = firstStarts.get(key);
    if (!first || start < first.start) firstStarts.set(key, { lane, start });
  }
  const starts = new Map<string, number[]>();
  for (const { lane, start } of firstStarts.values()) addTo(starts, lane, start);
  const gaps = [...starts.values()].flatMap((list) => {
    const sorted = [...new Set(list)].sort((a, b) => a - b);
    return sorted.slice(1).map((start, i) => start - (sorted[i] ?? start));
  });
  if (gaps.length === 0) return fallback;
  const { min, max } = BUILDER_LIMITS.sessionMinutes;
  return Math.min(max, Math.max(min, Math.min(...gaps)));
}

export function publishedOptions(rows: readonly PublishedRow[], meet: { startDate: string; endDate: string }): BuilderOptions {
  const defaults = defaultBuilderOptions(meet);
  const sessionMinutes = publishedSessionMinutes(rows, defaults.sessionMinutes);
  const firstStarts = new Map<string, number>();
  for (const row of rows) {
    const start = minutesOfStoredClock(row.startTime);
    if (row.date === '' || start === null) continue;
    firstStarts.set(row.date, Math.min(start, firstStarts.get(row.date) ?? start));
  }
  const latestFirstStart = MINUTES_PER_DAY - sessionMinutes;
  const days = [...firstStarts]
    .sort(([a], [b]) => compareBytes(a, b))
    .slice(0, MAX_BUILDER_DAYS)
    .map(([date, start]) => ({ date, firstStart: storedClockOf(Math.min(latestFirstStart, Math.max(WEIGH_IN_MINUTES, start))).slice(0, 5) }));
  const platforms = [...new Set([...rows].sort((a, b) => a.sessionId - b.sessionId).map((row) => row.platform.trim()))].filter((p) => p !== '').slice(0, MAX_BUILDER_PLATFORMS);
  return { ...defaults, sessionMinutes, days: days.length > 0 ? days : defaults.days, platforms: platforms.length > 0 ? platforms : defaults.platforms };
}
