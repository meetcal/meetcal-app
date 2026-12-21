import { candidateLifters, namesOfLifter, recordLifterName, rowsOfName } from '../lib/lifterCandidates';
import { isSport80Result, linkFor, mergeSighting, needsSourceHistories, sameLifterFields, sameLink, soleLifterIds, type LifterFields, type SourceHistories } from '../lib/lifters';
import { v, type Infer } from 'convex/values';
import { itemAt } from '../lib/json';
import { EVENT_RESULTS_MAX, MEMBER_REGISTRATIONS_MAX, readAll } from '../lib/boundedRead';
import { internalMutation, type MutationCtx } from '../_generated/server';
import type { Doc } from '../_generated/dataModel';
import { writeHistories } from '../lib/history';
import { isPlausibleResult } from '../lib/plausible';
import { agreedWchWeight, contradictsWchBest, sharedAffiliation, WCH_FEDERATION } from '../lib/wch';
import { normalizeFederation } from '../lib/normalize';
import { sourceIdOf, sport80FederationArg } from '../lib/sport80Sites';
import { daysBetween } from '../lib/dates';
import { normalizeName } from '../lib/names';
import { clearedColumns, exceedsShrink, RESULT_COLUMNS } from '../lib/shrinkGuard';
import { liftingResultsFields } from '../schema';
import { type WriteHint, recordWrite } from './hints';

type ResultFields = Pick<Doc<'lifting_results'>, 'federation' | 'age' | 'meet' | 'name' | 'adaptive' | 'date'>;

export function resultHints(row: ResultFields): WriteHint[] {
  const hints: WriteHint[] = [
    { kind: 'meet', key: row.meet },
    { kind: 'athlete', key: normalizeName(row.name), since: row.date },
    { kind: 'name', key: row.name },
  ];
  if (row.federation !== undefined && row.age !== undefined) {
    hints.push({ kind: 'nat', key: JSON.stringify([row.federation, row.age]) });
  }
  if (row.adaptive) hints.push({ kind: 'adaptive', key: '1' });
  return hints;
}

export function athleteKeys(hints: WriteHint[]): string[] {
  return hints.filter((h) => h.kind === 'athlete').map((h) => h.key);
}

const liftingResult = v.object(liftingResultsFields);

export type ResultIdentity = { meet: string; name: string; age?: string | null };

export const resultKey = (row: ResultIdentity) => JSON.stringify([row.meet, normalizeName(row.name), row.age ?? null]);

type ResultValues = Pick<Doc<'lifting_results'>, (typeof RESULT_COLUMNS)[number]>;

const sameResultValues = (a: ResultValues, b: ResultValues) => RESULT_COLUMNS.every((field) => a[field] === b[field]);

type ResultEntry = ResultValues & Pick<Doc<'lifting_results'>, 'federation' | 'adaptive' | 'wchProvince' | 'wchBirthYear' | 'wchAffiliationConflict'>;

export const sameResultEntry = (a: ResultEntry, b: ResultEntry) =>
  sameResultValues(a, b) &&
  a.federation === b.federation &&
  a.adaptive === b.adaptive &&
  a.wchProvince === b.wchProvince &&
  a.wchBirthYear === b.wchBirthYear &&
  a.wchAffiliationConflict === b.wchAffiliationConflict;

export const SAME_EDITION_DAYS = 180;

export function sameEditionDates(a: string, b: string): boolean {
  if (a === b) return true;
  return daysBetween(a, b) <= SAME_EDITION_DAYS;
}

export function sameEditionRows(stored: readonly Doc<'lifting_results'>[], incoming: { date: string }): Doc<'lifting_results'>[] {
  return stored.filter((row) => sameEditionDates(row.date, incoming.date));
}

export async function eventResultsByKey(ctx: MutationCtx, eventId: string): Promise<Map<string, Doc<'lifting_results'>[]>> {
  const byKey = new Map<string, Doc<'lifting_results'>[]>();
  const rows = await readAll(
    ctx.db
      .query('lifting_results')
      .withIndex('by_event_and_name', (q) => q.eq('eventId', eventId)),
    EVENT_RESULTS_MAX,
    'results of one event',
  );
  for (const row of rows.sort((a, b) => a._creationTime - b._creationTime)) {
    const key = resultKey(row);
    const list = byKey.get(key);
    if (list) list.push(row);
    else byKey.set(key, [row]);
  }
  return byKey;
}

function pickStored(rows: readonly Doc<'lifting_results'>[], name: string): Doc<'lifting_results'> {
  return rows.find((row) => row.name === name) ?? itemAt(rows, 0);
}

export const upsertLiftingResults = internalMutation({
  args: { rows: v.array(liftingResult), allowShrink: v.optional(v.boolean()) },
  handler: async (ctx, { rows, allowShrink }) => {
    return await writeResults(ctx, rows, allowShrink);
  },
});

type IncomingResult = Infer<typeof liftingResult>;

const ATTEMPT_NUMBERS = [1, 2, 3] as const;

type CanadianReplay = { snatchRanks: ReadonlyMap<string, number>; guardedKeys?: ReadonlySet<string> };

export function cjWasSnatchRank(row: ResultIdentity & { cj1?: number }, ranks?: ReadonlyMap<string, number>): boolean {
  return row.cj1 !== undefined && ranks?.get(resultKey(row)) === Math.abs(row.cj1);
}

function verifiedWeight(previous: number | undefined, incoming: number | undefined, guarded: boolean) {
  if (incoming === undefined) return previous;
  if (previous === undefined) return incoming;
  const agreed = agreedWchWeight(previous, incoming);
  if (agreed !== null) return agreed;
  if (guarded) throw new Error('conflicting Canadian bodyweights on a guarded replay');
  return incoming;
}

function keepVerifiedLifts(incoming: IncomingResult, previous: Doc<'lifting_results'>, replay?: CanadianReplay): IncomingResult {
  const plausible = isPlausibleResult(previous);
  const guarded = !!replay && plausible && (!replay.guardedKeys || replay.guardedKeys.has(resultKey(incoming)));
  const { province, born, conflict } = sharedAffiliation([previous, incoming]);
  const result: IncomingResult = {
    ...incoming,
    wchAffiliationConflict: conflict ? true : undefined,
    wchProvince: province,
    wchBirthYear: born,
    bodyWeight: verifiedWeight(previous.bodyWeight, incoming.bodyWeight, guarded),
  };
  if (guarded && previous.total !== undefined && incoming.total !== previous.total) throw new Error('conflicting partial or complete Canadian totals');
  for (const lift of ['snatch', 'cj'] as const) {
    const bestField = `${lift}Best` as const;
    const priorBest = previous[bestField];
    if (plausible && priorBest && !incoming[bestField]) {
      if (previous.total || incoming.total || ATTEMPT_NUMBERS.some((attempt) => incoming[`${lift}${attempt}`] !== undefined)) {
        throw new Error('conflicting partial Canadian result would clear a recorded best lift');
      }
      result[bestField] = priorBest;
    }
    const best = result[bestField];
    if (guarded && priorBest && best !== priorBest) throw new Error('conflicting partial or complete Canadian best lifts');
    if (
      contradictsWchBest(
        priorBest ?? 0,
        ATTEMPT_NUMBERS.map((number) => previous[`${lift}${number}`]),
      )
    )
      continue;
    for (const number of ATTEMPT_NUMBERS) {
      const field = `${lift}${number}` as const;
      if (previous[field] === undefined) continue;
      const wasRank = field === 'cj1' && cjWasSnatchRank(previous, replay?.snatchRanks);
      if (incoming[field] !== undefined) {
        if (guarded && previous[field] !== incoming[field] && !wasRank) throw new Error('conflicting Canadian attempts on a guarded replay');
        continue;
      }
      if (wasRank && previous[field] !== best) continue;
      if (priorBest !== best) {
        if (!plausible) continue;
        throw new Error('conflicting partial Canadian result would clear a recorded attempt');
      }
      if (previous[field] > (best ?? 0)) continue;
      result[field] = previous[field];
    }
    if (
      contradictsWchBest(
        best ?? 0,
        ATTEMPT_NUMBERS.map((number) => result[`${lift}${number}`]),
      )
    )
      throw new Error('Canadian attempts contradict the recorded best lift');
  }
  if (!isPlausibleResult(result)) throw new Error('conflicting partial Canadian results cannot be combined');
  return result;
}

export async function writeResults(ctx: MutationCtx, rows: IncomingResult[], allowShrink = false, hints: WriteHint[] = [], replay?: CanadianReplay) {
  const events = new Map<string, Map<string, Doc<'lifting_results'>[]>>();
  const storedUnder = async (row: (typeof rows)[number]) => {
    let byKey = events.get(row.eventId);
    if (!byKey) {
      byKey = await eventResultsByKey(ctx, row.eventId);
      events.set(row.eventId, byKey);
    }
    const key = resultKey(row);
    const matches = sameEditionRows(byKey.get(key) ?? [], row);
    if (row.federation !== WCH_FEDERATION) return { byKey, key, matches };
    const canadian = matches.filter((stored) => stored.federation === WCH_FEDERATION);
    if (canadian.length > 1) throw new Error('multiple Canadian results share a lifter and category');
    return { byKey, key, matches: canadian };
  };
  const prepared = [];
  const updates = [];
  for (const row of rows) {
    if (allowShrink && !replay?.guardedKeys?.has(resultKey(row))) {
      prepared.push(row);
      continue;
    }
    const { matches } = await storedUnder(row);
    const stored = matches.length ? pickStored(matches, row.name) : null;
    const next = stored && row.federation === WCH_FEDERATION ? keepVerifiedLifts(row, stored, replay) : row;
    if (stored && !allowShrink) {
      const removedRank = row.federation === WCH_FEDERATION && next.cj1 === undefined && cjWasSnatchRank(stored, replay?.snatchRanks);
      updates.push({ stored: removedRank ? { ...stored, cj1: undefined } : stored, next });
    }
    prepared.push(next);
  }
  const emptied = clearedColumns(updates);
  if (emptied.length) {
    throw new Error(
      `refusing to clear ${emptied.join(', ')} on most of ${updates.length} stored results (a source column renamed?). ` +
        `If the source really cleared them, rerun its sync with '{"allowShrink":true}'`,
    );
  }
  let inserted = 0;
  let updated = 0;
  let unchanged = 0;
  let duplicates = 0;
  for (const row of prepared) {
    const { legacyId: _legacy, nameKey: _key, ...fields } = row;
    const doc = {
      ...fields,
      federation: fields.federation === undefined ? undefined : normalizeFederation(fields.federation),
      nameKey: normalizeName(row.name),
    };
    const { byKey, key, matches } = await storedUnder(row);
    const otherEditions = (byKey.get(key) ?? []).filter((stored) => !matches.includes(stored));
    if (matches.length === 0) {
      const _id = await ctx.db.insert('lifting_results', doc);
      byKey.set(key, [...otherEditions, { ...doc, _id, _creationTime: Date.now() }]);
      inserted += 1;
      hints.push(...resultHints(doc));
      continue;
    }
    const existing = pickStored(matches, row.name);
    for (const copy of matches) {
      if (copy === existing) continue;
      hints.push(...resultHints(copy));
      await ctx.db.delete(copy._id);
      duplicates += 1;
    }
    const { _id, _creationTime, legacyId, lifterId, lifterMatch, soleLifterId, ...sourceValues } = existing;
    byKey.set(key, [...otherEditions, { ...doc, legacyId, lifterId, lifterMatch, soleLifterId, _id, _creationTime }]);
    if (sameValues(sourceValues, doc)) {
      unchanged += 1;
      continue;
    }
    hints.push(...resultHints(existing));
    await ctx.db.replace(_id, { ...doc, legacyId, lifterId, lifterMatch, soleLifterId });
    updated += 1;
    hints.push(...resultHints(doc));
  }
  if (hints.length > 0) {
    await writeHistories(ctx, athleteKeys(hints));
    await recordWrite(ctx, 'lifting_results', hints);
  }
  return { inserted, updated, unchanged, duplicates };
}

function sameValues(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    if (a[key] === undefined && b[key] === undefined) continue;
    if (a[key] !== b[key]) return false;
  }
  return true;
}

export async function deleteResultRows(ctx: MutationCtx, rows: readonly Doc<'lifting_results'>[], hints: WriteHint[] = []): Promise<number> {
  for (const row of rows) {
    hints.push(...resultHints(row));
    await ctx.db.delete(row._id);
  }
  if (rows.length > 0) {
    await writeHistories(ctx, athleteKeys(hints));
    await recordWrite(ctx, 'lifting_results', hints);
  }
  return rows.length;
}

export const deleteLiftingResults = internalMutation({
  args: {
    keys: v.array(v.object({ eventId: v.string(), meet: v.string(), name: v.string(), age: v.optional(v.union(v.string(), v.null())) })),
  },
  handler: async (ctx, { keys }) => {
    const events = new Map<string, Map<string, Doc<'lifting_results'>[]>>();
    const rows = new Map<string, Doc<'lifting_results'>>();
    for (const key of keys) {
      let byKey = events.get(key.eventId);
      if (!byKey) {
        byKey = await eventResultsByKey(ctx, key.eventId);
        events.set(key.eventId, byKey);
      }
      const matches =
        key.age === undefined
          ? [...byKey.values()].flat().filter((row) => resultKey({ ...row, age: null }) === resultKey({ ...key, age: null }))
          : (byKey.get(resultKey(key)) ?? []);
      for (const row of matches) rows.set(row._id, row);
    }
    return { deleted: await deleteResultRows(ctx, [...rows.values()]) };
  },
});

const RESULT_PRUNE_LIMIT = { share: 0.1, min: 5 };

export const RESULT_PRUNE_BATCH = 200;

export const pruneEventResults = internalMutation({
  args: {
    eventId: v.string(),
    federation: v.optional(sport80FederationArg),
    keep: v.array(v.object({ meet: v.string(), name: v.string(), age: v.union(v.string(), v.null()), date: v.string() })),
    allowShrink: v.optional(v.boolean()),
  },
  handler: async (ctx, { eventId, federation = 'USAW', keep, allowShrink }) => {
    if (!eventId) throw new Error('eventId is required');
    if (keep.length === 0) throw new Error(`refusing to prune event ${eventId}'s results against an empty payload`);
    const kept = new Set(keep.map(resultKey));
    const names = new Set(keep.map((row) => normalizeName(row.name)));
    const dates = [...new Set(keep.map((row) => row.date))];
    const stored = (
      await readAll(
        ctx.db
          .query('lifting_results')
          .withIndex('by_event_and_name', (q) => q.eq('eventId', eventId)),
        EVENT_RESULTS_MAX,
        'results of one event',
      )
    ).filter((row) => row.federation === federation && !row.adaptive && dates.some((date) => sameEditionDates(row.date, date)));
    const stale = stored.filter((row) => !kept.has(resultKey(row)));
    const dropped = stale.filter((row) => !names.has(normalizeName(row.name)));
    const retitled = stale.filter((row) => names.has(normalizeName(row.name)));
    if (!allowShrink && exceedsShrink(dropped.length, stored.length - retitled.length, RESULT_PRUNE_LIMIT)) {
      throw new Error(
        `refusing to delete ${dropped.length} of event ${eventId}'s ${stored.length - retitled.length} stored results no longer in its Sport80 table ` +
          `(${dropped.slice(0, 10).map((row) => row.name).join(', ')}${dropped.length > 10 ? ', …' : ''}). ` +
          `If Sport80 really dropped them: npx convex run scrapers/sport80:run '{"federation":"${federation}","only":["${sourceIdOf(eventId)}"],"years":[${dates[0]?.slice(0, 4) ?? ''}],"allowShrink":true}' (add --prod for production)`,
      );
    }
    const deleted = await deleteResultRows(ctx, [...dropped, ...retitled].slice(0, RESULT_PRUNE_BATCH));
    return { deleted, remaining: stale.length - deleted };
  },
});

export const MAX_LIFTER_SIGHTINGS = 500;

const lifterSightingArg = v.object({
  athleteId: v.string(),
  membership: v.union(v.string(), v.null()),
  name: v.string(),
  gender: v.union(v.string(), v.null()),
  birthYear: v.union(v.number(), v.null()),
  club: v.union(v.string(), v.null()),
  wso: v.union(v.string(), v.null()),
  date: v.string(),
});

type LifterSightingArg = Infer<typeof lifterSightingArg>;

function lifterFieldsOf(doc: Doc<'lifters'>): LifterFields {
  const { _id, _creationTime, ...fields } = doc;
  return fields;
}

async function recordMembership(ctx: MutationCtx, membership: string, athleteId: string): Promise<boolean> {
  const existing = await ctx.db
    .query('lifter_memberships')
    .withIndex('by_membership', (q) => q.eq('membership', membership))
    .unique();
  if (!existing) await ctx.db.insert('lifter_memberships', { membership, athleteId });
  else if (existing.athleteId !== athleteId) await ctx.db.patch(existing._id, { athleteId });
  else return false;
  return true;
}

async function memberMeetHints(ctx: MutationCtx, memberships: Iterable<string>): Promise<WriteHint[]> {
  const meets = new Set<string>();
  for (const memberId of memberships) {
    const registrations = await readAll(
      ctx.db.query('athletes').withIndex('by_memberId', (q) => q.eq('memberId', memberId)),
      MEMBER_REGISTRATIONS_MAX,
      'registrations of one member',
    );
    for (const registration of registrations) meets.add(registration.meet);
  }
  return [...meets].map((meet) => ({ kind: 'meet', key: meet }));
}

export async function queueRelink(ctx: MutationCtx, nameKey: string): Promise<void> {
  const queued = await ctx.db
    .query('lifter_relinks')
    .withIndex('by_nameKey', (q) => q.eq('nameKey', nameKey))
    .first();
  if (!queued) await ctx.db.insert('lifter_relinks', { nameKey });
}

async function clearRelink(ctx: MutationCtx, nameKey: string): Promise<void> {
  const queued = await ctx.db
    .query('lifter_relinks')
    .withIndex('by_nameKey', (q) => q.eq('nameKey', nameKey))
    .first();
  if (queued) await ctx.db.delete(queued._id);
}

export const MAX_QUEUED_RELINK_NAMES = 500;

export const queueLifterRelinks = internalMutation({
  args: { nameKeys: v.array(v.string()) },
  handler: async (ctx, { nameKeys }) => {
    if (nameKeys.length > MAX_QUEUED_RELINK_NAMES) throw new Error(`at most ${MAX_QUEUED_RELINK_NAMES} names a call, got ${nameKeys.length}`);
    for (const nameKey of new Set(nameKeys)) await queueRelink(ctx, nameKey);
  },
});

export const upsertLifters = internalMutation({
  args: { sightings: v.array(lifterSightingArg), queueRelinks: v.optional(v.boolean()) },
  handler: async (ctx, { sightings, queueRelinks }) => {
    if (sightings.length > MAX_LIFTER_SIGHTINGS) throw new Error(`at most ${MAX_LIFTER_SIGHTINGS} sightings a call, got ${sightings.length}`);
    const byAthlete = new Map<string, LifterSightingArg[]>();
    for (const sighting of sightings) byAthlete.set(sighting.athleteId, [...(byAthlete.get(sighting.athleteId) ?? []), sighting]);
    let inserted = 0;
    let updated = 0;
    let unchanged = 0;
    const changedKeys = new Set<string>();
    const changedMemberships = new Set<string>();
    for (const [athleteId, list] of byAthlete) {
      const existing = await ctx.db
        .query('lifters')
        .withIndex('by_athleteId', (q) => q.eq('athleteId', athleteId))
        .unique();
      const stored = existing ? lifterFieldsOf(existing) : null;
      const merged = list.reduce<LifterFields | null>((lifter, sighting) => mergeSighting(lifter, sighting), stored);
      if (merged === null) continue;
      if (existing === null || stored === null) {
        await ctx.db.insert('lifters', merged);
        inserted += 1;
        changedKeys.add(merged.nameKey);
      } else if (sameLifterFields(stored, merged)) {
        unchanged += 1;
      } else {
        await ctx.db.replace(existing._id, merged);
        updated += 1;
      }
      await recordLifterName(ctx, merged.nameKey, athleteId);
      if (stored !== null && stored.nameKey !== merged.nameKey) await recordLifterName(ctx, stored.nameKey, athleteId);
      if (stored !== null && (stored.nameKey !== merged.nameKey || stored.gender !== merged.gender || stored.birthYear !== merged.birthYear)) {
        for (const nameKey of await namesOfLifter(ctx, athleteId)) changedKeys.add(nameKey);
      }
      const memberships = new Set(list.map((sighting) => sighting.membership).filter((m): m is string => m !== null));
      for (const membership of memberships) if (await recordMembership(ctx, membership, athleteId)) changedMemberships.add(membership);
    }
    const meetHints = await memberMeetHints(ctx, changedMemberships);
    if (meetHints.length > 0) await recordWrite(ctx, 'athletes', meetHints);
    if (queueRelinks !== false) for (const nameKey of changedKeys) await queueRelink(ctx, nameKey);
    return { inserted, updated, unchanged, changedKeys: [...changedKeys] };
  },
});

export const MAX_LINK_NAMES = 50;

const sourceResultArg = v.object({ date: v.string(), meet: v.string(), age: v.string(), total: v.number(), snatchBest: v.number(), cjBest: v.number() });

const nameToLink = v.object({
  nameKey: v.string(),
  histories: v.optional(v.array(v.object({ athleteId: v.string(), results: v.array(sourceResultArg) }))),
});

export const linkLifterResults = internalMutation({
  args: { names: v.array(nameToLink), dryRun: v.optional(v.boolean()) },
  handler: async (ctx, { names, dryRun }) => {
    if (names.length > MAX_LINK_NAMES) throw new Error(`at most ${MAX_LINK_NAMES} names a call, got ${names.length}`);
    const counts = { history: 0, fit: 0, unlinked: 0, changed: 0 };
    const stale: string[] = [];
    for (const { nameKey, histories } of names) {
      const rows = await rowsOfName(ctx, nameKey);
      const lifters = await candidateLifters(ctx, nameKey);
      let sources: SourceHistories | null = null;
      if (needsSourceHistories(lifters.length, rows.some(isSport80Result))) {
        const given = new Map((histories ?? []).map((history) => [history.athleteId, history.results]));
        if (lifters.some((lifter) => !given.has(lifter.athleteId))) {
          stale.push(nameKey);
          continue;
        }
        sources = given;
      }
      const hints: WriteHint[] = [];
      const links = rows.map((row) => linkFor(row, lifters, sources));
      const soles = soleLifterIds(rows, links.map((link) => link?.lifterId), lifters);
      rows.forEach((row, index) => {
        const link = links[index] ?? null;
        counts[link?.lifterMatch ?? 'unlinked'] += 1;
        if (sameLink(row, link, soles[index])) return;
        counts.changed += 1;
        hints.push(...resultHints(row));
      });
      if (!dryRun) {
        for (const [index, row] of rows.entries()) {
          const link = links[index] ?? null;
          const soleLifterId = soles[index];
          if (!sameLink(row, link, soleLifterId)) await ctx.db.patch(row._id, { lifterId: link?.lifterId, lifterMatch: link?.lifterMatch, soleLifterId });
        }
      }
      if (dryRun) continue;
      await writeHistories(ctx, [nameKey]);
      if (hints.length > 0) await recordWrite(ctx, 'lifting_results', hints);
      await clearRelink(ctx, nameKey);
    }
    return { ...counts, stale };
  },
});

export const markSoleLifterRows = internalMutation({
  args: { names: v.array(v.string()) },
  handler: async (ctx, { names }): Promise<number> => {
    if (names.length > MAX_LINK_NAMES) throw new Error(`at most ${MAX_LINK_NAMES} names a call, got ${names.length}`);
    let marked = 0;
    for (const nameKey of names) {
      const rows = await rowsOfName(ctx, nameKey);
      const soles = soleLifterIds(rows, rows.map((row) => row.lifterId), await candidateLifters(ctx, nameKey));
      const changed = rows.flatMap((row, index) => (row.soleLifterId === soles[index] ? [] : [{ row, soleLifterId: soles[index] }]));
      if (changed.length === 0) continue;
      for (const { row, soleLifterId } of changed) await ctx.db.patch(row._id, { soleLifterId });
      await writeHistories(ctx, [nameKey]);
      await recordWrite(ctx, 'lifting_results', changed.flatMap(({ row }) => resultHints(row)));
      marked += changed.length;
    }
    return marked;
  },
});
