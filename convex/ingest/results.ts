import { eventResultDocs } from '../lib/meetReads';
import { candidateLifters, namesOfLifter, recordLifterName, rowsOfName } from '../lib/lifterCandidates';
import { isSport80Result, mergeSighting, needsSourceHistories, sameLifterFields, sameLink, sameSourceResult, soleLifterIds, type LifterFields, type SourceHistories } from '../lib/lifters';
import { v, type Infer } from 'convex/values';
import { itemAt } from '../lib/json';
import { internalMutation, type MutationCtx } from '../_generated/server';
import type { Doc } from '../_generated/dataModel';
import { writeHistories } from '../lib/history';
import { membershipsOfLifter, registrationsOfMember } from '../lib/lifterHistory';
import { normalizeFederation } from '../lib/normalize';
import { sourceIdOf, sport80FederationArg } from '../lib/sport80Sites';
import { sameEditionDates } from '../lib/dates';
import { normalizeName } from '../lib/names';
import { listedInSource, matchedByHandBefore, matchedToName, resultKey, sameResultValues, saysNameShared, unresolvedResult, type ResultValues } from '../lib/results';
import { compareBytes } from '../lib/sort';
import { natHintKey } from '../lib/viewKeys';
import { clearedColumns, exceedsShrink, RESULT_COLUMNS } from '../lib/shrinkGuard';
import { liftingResultsFields } from '../schema';
import { type WriteHint, recordWrite } from './hints';
import { groupBy } from '../lib/groupBy';
import { isSuppressed, suppressedAthletes, type SuppressedAthlete } from '../lib/suppression';
import { linksForStoredResults, forgetCorrected, forgetUnlisted, forgetWithheld, samePlace, sortedBySuppression, sortWithheld, withheldUnder, withholdResults, withRespelledNamesakes, type WithheldResult } from '../lib/withheldResults';
import { shownSightings } from './suppressedSightings';

type ResultFields = Pick<Doc<'lifting_results'>, 'federation' | 'age' | 'meet' | 'name' | 'adaptive' | 'date'>;

export function resultHints(row: ResultFields): WriteHint[] {
  const hints: WriteHint[] = [
    { kind: 'meet', key: row.meet },
    { kind: 'athlete', key: normalizeName(row.name), since: row.date },
    { kind: 'name', key: row.name },
  ];
  if (row.federation !== undefined && row.age !== undefined) {
    hints.push({ kind: 'nat', key: natHintKey(row.federation, row.age) });
  }
  if (row.adaptive) hints.push({ kind: 'adaptive', key: '1' });
  return hints;
}

export function athleteKeys(hints: WriteHint[]): string[] {
  return hints.filter((h) => h.kind === 'athlete').map((h) => h.key);
}

const liftingResult = v.object(liftingResultsFields);

export { resultKey };

type ResultEntry = ResultValues & Pick<Doc<'lifting_results'>, 'federation' | 'adaptive' | 'wchProvince' | 'wchBirthYear' | 'wchAffiliationConflict'>;

export const sameResultEntry = (a: ResultEntry, b: ResultEntry) =>
  sameResultValues(a, b) &&
  a.federation === b.federation &&
  a.adaptive === b.adaptive &&
  a.wchProvince === b.wchProvince &&
  a.wchBirthYear === b.wchBirthYear &&
  a.wchAffiliationConflict === b.wchAffiliationConflict;

export async function eventResultsByKey(ctx: MutationCtx, eventId: string): Promise<Map<string, Doc<'lifting_results'>[]>> {
  const byKey = new Map<string, Doc<'lifting_results'>[]>();
  const rows = await eventResultDocs(ctx, eventId);
  for (const row of rows.sort((a, b) => a._creationTime - b._creationTime)) {
    const key = resultKey(row);
    const list = byKey.get(key);
    if (list) list.push(row);
    else byKey.set(key, [row]);
  }
  return byKey;
}

export function mostLinked(rows: readonly Doc<'lifting_results'>[]): readonly Doc<'lifting_results'>[] {
  const byHand = rows.filter((row) => row.lifterMatch === 'manual');
  if (byHand.length) return byHand;
  const confirmed = rows.filter((row) => row.lifterId !== undefined);
  if (confirmed.length) return confirmed;
  const marked = rows.filter((row) => row.soleLifterId !== undefined);
  return marked.length ? marked : rows;
}

function pickStored(rows: readonly Doc<'lifting_results'>[], name: string): Doc<'lifting_results'> {
  const linked = mostLinked(rows);
  return linked.find((row) => row.name === name) ?? itemAt(linked, 0);
}

export const upsertLiftingResults = internalMutation({
  args: { rows: v.array(liftingResult), allowShrink: v.optional(v.boolean()), incomplete: v.optional(v.boolean()) },
  handler: async (ctx, { rows, ...options }) => {
    return await writeResults(ctx, rows, options);
  },
});

type IncomingResult = Infer<typeof liftingResult>;

type StoredResult = Doc<'lifting_results'>;

export function sameStoredPerformance(a: StoredResult, b: StoredResult) {
  const [lifter, other] = [a, b].map((row) => row.lifterId ?? row.soleLifterId);
  const apart = (matchedToName(a) && b.lifterId !== undefined) || (matchedToName(b) && a.lifterId !== undefined);
  const maySharePerson = !apart && (lifter === undefined || other === undefined || lifter === other);
  return !a.identityConflict && !b.identityConflict && maySharePerson && sameResultEntry(a, b);
}

type WriteOptions = {
  allowShrink?: boolean;
  incomplete?: boolean;
  personKnown?: boolean;
  hints?: WriteHint[];
  storedMatches?: (matches: StoredResult[]) => StoredResult[];
  isRival?: (old: StoredResult) => boolean;
  merge?: (incoming: IncomingResult, stored: StoredResult) => IncomingResult;
};

function editionWrites(incoming: IncomingResult[], stored: StoredResult[], named: readonly StoredResult[], listedElsewhere: readonly IncomingResult[], merge: WriteOptions['merge']) {
  const matchedByHand = named.filter(matchedByHandBefore);
  const distinct: IncomingResult[] = [];
  for (const row of incoming.sort((a, b) => compareBytes(a.name, b.name))) {
    if (!distinct.some((other) => sameResultEntry(other, row))) distinct.push(row);
  }
  const remaining = new Set<StoredResult>();
  const copies: StoredResult[] = [];
  for (const old of stored) {
    const same = [...remaining].find((r) => sameStoredPerformance(old, r));
    if (!same) {
      remaining.add(old);
      continue;
    }
    const preferred = distinct.find((row) => sameResultEntry(row, old)) ?? itemAt(distinct, 0);
    const keep = pickStored([same, old], preferred.name);
    remaining.delete(same);
    remaining.add(keep);
    copies.push(keep === old ? same : old);
  }
  const listedFirst = (rows: StoredResult[]) => (rows.some(listedInSource) ? rows.filter(listedInSource) : rows);
  const available = distinct.map((row) => {
    const same = listedFirst([...remaining].filter((old) => sameResultEntry(old, row)));
    const match = same.length ? pickStored(same, row.name) : undefined;
    if (match) remaining.delete(match);
    return { row, match };
  });
  const changed = available.filter(({ match }) => !match);
  const repeatsStoredResult = (old: StoredResult, row: IncomingResult) => named.some((other) => other._id !== old._id && !matchedToName(other) && sameResultValues(other, row));
  const samePersonHeldPlaceOf = (old: StoredResult, row: IncomingResult) => named.some((other) => resultKey(other) === resultKey(row) && (matchedToName(other) || sameResultValues(other, old)));
  const repeatsListedResult = (old: StoredResult, row: IncomingResult) => listedElsewhere.some((other) => sameResultValues(other, row) && !samePersonHeldPlaceOf(old, other));
  const takesOverAnswer = (old: StoredResult, row: IncomingResult) => saysNameShared(old) && (repeatsStoredResult(old, row) || repeatsListedResult(old, row));
  const sameLifts = changed.flatMap((entry) => {
    const copies = [...remaining].filter((old) => listedInSource(old) && sameSourceResult(old, entry.row) && !takesOverAnswer(old, entry.row));
    const rivals = changed.filter((other) => sameSourceResult(other.row, entry.row));
    return copies.length === 1 && rivals.length === 1 ? [{ entry, old: itemAt(copies, 0) }] : [];
  });
  for (const { entry, old } of sameLifts) {
    entry.match = old;
    remaining.delete(old);
  }
  const unmatched = available.filter(({ match }) => !match);
  const [only, ...others] = [...remaining].filter(listedInSource);
  const [added] = unmatched;
  if (unmatched.length === 1 && added && only && others.length === 0 && !takesOverAnswer(only, added.row)) {
    added.match = only;
    remaining.delete(only);
  }
  const conflict = available.length + remaining.size > 1;
  const writes = available.map(({ row, match }) => {
    const next = match && merge ? merge(row, match) : row;
    const unchanged = match !== undefined && listedInSource(match) && sameResultEntry(match, next);
    const decided = match?.lifterMatch === 'manual';
    const reopened = unchanged ? !decided && matchedByHandBefore(match) : matchedByHand.length > 0;
    const sameNumbers = named.filter((old) => sameResultValues(old, next));
    const answeredAs = match ? [match, ...sameNumbers] : sameNumbers.length > 0 ? sameNumbers : matchedByHand;
    const nameShared = reopened && (unchanged ? match.nameShared : answeredAs.some(saysNameShared)) ? true : undefined;
    const waits = match?.identityConflict === 'waiting' || (!conflict && match?.identityConflict === 'unmatched');
    const identityConflict: StoredResult['identityConflict'] = reopened ? 'reopened' : waits ? 'waiting' : conflict ? 'collision' : undefined;
    const confirmed = decided || match?.identityConflict || match?.lifterMatch === 'history';
    const keepLink = unchanged ? !conflict || confirmed : !conflict && !reopened;
    return { next, stored: match, identityConflict, nameShared, keepLink };
  });
  return { writes, copies, retained: [...remaining] };
}

export const repeatsWaitingResult = (row: StoredResult, named: readonly StoredResult[]) =>
  named.some((other) => other._id !== row._id && other.eventId === row.eventId && unresolvedResult(other) && sameEditionDates(other.date, row.date) && sameResultValues(other, row));

async function askAboutRepeats(ctx: MutationCtx, nameKey: string, waitedBefore: readonly StoredResult[], eventIds: ReadonlySet<string>, rewritten: ReadonlySet<StoredResult['_id']>, partial: boolean, hints: WriteHint[]): Promise<number> {
  const named = (await rowsOfName(ctx, nameKey)).filter((row) => eventIds.has(row.eventId));
  const copies = named.filter((row) => !row.identityConflict && row.lifterMatch !== 'manual' && (rewritten.has(row._id) || (!row.lifterId && !partial)) && repeatsWaitingResult(row, [...named, ...waitedBefore]));
  await askAbout(ctx, copies, { identityConflict: 'waiting' }, hints);
  return copies.length;
}

const hasItsPerson = (row: StoredResult) => row.lifterId !== undefined || row.lifterMatch === 'manual';

const storedPairs = (writes: readonly { stored: StoredResult | undefined; next: IncomingResult }[]) =>
  writes.flatMap(({ stored, next }) => stored ? [{ stored, next }] : []);

const waitsForPerson = (row: StoredResult) => unresolvedResult(row) || matchedByHandBefore(row);

async function retireReplaced(ctx: MutationCtx, received: readonly IncomingResult[], withheld: readonly IncomingResult[], hints: WriteHint[]): Promise<void> {
  for (const [eventId, held] of groupBy(withheld, (row) => row.eventId)) {
    const isReplaced = (old: StoredResult) => held.some((row) => samePlace(row, old)) && !received.some((row) => samePlace(row, old) && sameResultValues(row, old));
    const replaced = (await eventResultDocs(ctx, eventId)).filter(isReplaced);
    if (replaced.length === 0) continue;
    for (const old of replaced.filter((row) => waitsForPerson(row) && listedInSource(row))) await markUnmatched(ctx, old, hints);
    await deleteResultRows(ctx, replaced.filter((row) => !waitsForPerson(row)), hints);
  }
}

export async function writeResults(ctx: MutationCtx, received: IncomingResult[], { allowShrink = false, incomplete, personKnown = false, hints = [], storedMatches, isRival, merge }: WriteOptions = {}) {
  const normalized = received.map((row) => row.federation === undefined ? row : { ...row, federation: normalizeFederation(row.federation) });
  const { shown: rows, withheld } = personKnown ? { shown: normalized, withheld: [] } : await sortedBySuppression(ctx, normalized);
  const partial = incomplete === true && !allowShrink;
  if (!personKnown && incomplete !== true) {
    await forgetCorrected(ctx, normalized);
    await retireReplaced(ctx, normalized, withheld, hints);
  }
  for (const nameKey of await withholdResults(ctx, withheld)) await queueRelink(ctx, nameKey);
  const prepared = [];
  const duplicates: StoredResult[] = [];
  const retained: StoredResult[] = [];
  const heldBack: { stored: StoredResult; next: IncomingResult }[] = [];
  const waiting = new Map<string, StoredResult[]>();
  const waits = (nameKey: string, before: StoredResult[] = []) => waiting.set(nameKey, [...(waiting.get(nameKey) ?? []), ...before]);
  const rewritten = new Set<StoredResult['_id']>();
  let refused = 0;
  for (const [eventId, eventRows] of groupBy(rows, (r) => r.eventId)) {
    const byKey = await eventResultsByKey(ctx, eventId);
    const storedRows = [...byKey.values()].flat();
    const storedByName = groupBy(storedRows, (row) => normalizeName(row.name));
    const written = new Set(eventRows.map((row) => normalizeName(row.name)));
    for (const row of storedRows) if (unresolvedResult(row) && written.has(normalizeName(row.name))) waits(normalizeName(row.name), [row]);
    for (const [key, group] of groupBy(eventRows, resultKey)) {
      const editions = groupBy(group, (r) => r.date);
      const stored = groupBy(byKey.get(key) ?? [], (old) => {
        if (editions.has(old.date)) return old.date;
        const dates = [...editions.keys()].filter((date) => sameEditionDates(old.date, date));
        if (dates.length > 1) throw new Error(`ambiguous edition in event ${eventId} for ${key} on ${old.date}`);
        return dates[0];
      });
      for (const [date, incoming] of editions) {
        const matches = stored.get(date) ?? [];
        const nameKey = normalizeName(itemAt(incoming, 0).name);
        const ofName = (storedByName.get(nameKey) ?? []).filter((old) => sameEditionDates(old.date, date));
        const listedElsewhere = eventRows.filter((row) => normalizeName(row.name) === nameKey && resultKey(row) !== key && sameEditionDates(row.date, date));
        const plan = editionWrites(incoming, storedMatches ? storedMatches(matches) : matches, ofName, listedElsewhere, merge);
        if (partial && (plan.retained.some((old) => old.identityConflict !== 'unmatched') || plan.writes.some(({ stored, next }) => stored && (stored.date !== date || !sameResultEntry(stored, next))))) {
          console.warn(`event ${eventId}: incomplete source, stored results for ${key} left as they are`);
          heldBack.push(...storedPairs(plan.writes));
          refused += incoming.length;
          continue;
        }
        const rivals = isRival ? matches.filter(isRival) : [];
        await askAbout(ctx, rivals.filter((old) => !old.identityConflict && !hasItsPerson(old)), { identityConflict: 'collision' }, hints);
        prepared.push(...plan.writes.map((write) => (rivals.length === 0 || (write.stored && hasItsPerson(write.stored)) ? write : { ...write, identityConflict: write.identityConflict ?? ('collision' as const), keepLink: false })));
        if (!partial) duplicates.push(...plan.copies);
        retained.push(...plan.retained);
      }
    }
  }
  const updates = allowShrink ? [] : [...storedPairs(prepared), ...heldBack];
  const emptied = clearedColumns(updates);
  if (emptied.length) {
    throw new Error(
      `refusing to clear ${emptied.join(', ')} on most of ${updates.length} stored results (a source column renamed?). ` +
        `If the source really cleared them, rerun its sync with '{"allowShrink":true}'`,
    );
  }
  let inserted = 0;
  let updated = 0;
  let unchanged = rows.length - prepared.length - refused;
  let ambiguous = retained.length;
  const relink = new Set<string>();
  for (const copy of duplicates) {
    hints.push(...resultHints(copy));
    await ctx.db.delete(copy._id);
  }
  for (const old of retained) {
    if (old.identityConflict === 'unmatched') continue;
    await markUnmatched(ctx, old, hints);
    waits(normalizeName(old.name));
  }
  for (const { next: row, stored: existing, identityConflict, nameShared, keepLink } of prepared) {
    const { legacyId: _legacy, nameKey: _key, ...fields } = row;
    const doc: Omit<StoredResult, '_id' | '_creationTime'> = {
      ...fields,
      nameKey: normalizeName(row.name),
      identityConflict,
      nameShared,
      lifterId: keepLink ? existing?.lifterId : undefined,
      lifterMatch: keepLink ? existing?.lifterMatch : undefined,
      soleLifterId: identityConflict ? undefined : existing?.soleLifterId,
      legacyId: existing?.legacyId,
    };
    if (unresolvedResult(doc)) {
      ambiguous += 1;
      relink.add(normalizeName(row.name));
      waits(normalizeName(row.name));
    }
    if (!existing) {
      rewritten.add(await ctx.db.insert('lifting_results', doc));
      inserted += 1;
    } else {
      const { _id, _creationTime, ...sourceValues } = existing;
      if (sameValues(sourceValues, doc)) {
        unchanged += 1;
        continue;
      }
      hints.push(...resultHints(existing));
      await ctx.db.replace(_id, doc);
      if (unresolvedResult(existing) || !sameResultValues(existing, row)) rewritten.add(_id);
      updated += 1;
    }
    const otherLifts = existing && isSport80Result(row) && !(sameSourceResult(existing, row) && sameResultValues(existing, row));
    if (identityConflict || existing?.identityConflict || otherLifts || (existing?.lifterMatch && !keepLink)) relink.add(normalizeName(row.name));
    hints.push(...resultHints(doc));
  }
  for (const key of relink) await queueRelink(ctx, key);
  const eventIds = new Set(rows.map((row) => row.eventId));
  for (const [key, before] of waiting) ambiguous += await askAboutRepeats(ctx, key, before, eventIds, rewritten, partial, hints);
  if (hints.length > 0) {
    await writeHistories(ctx, athleteKeys(hints));
    await recordWrite(ctx, 'lifting_results', hints);
  }
  return { inserted, updated, unchanged, duplicates: duplicates.length, ambiguous, refused };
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
    if (matchedByHandBefore(row)) await queueRelink(ctx, normalizeName(row.name));
  }
  if (hints.length > 0) {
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

async function askAbout(ctx: MutationCtx, rows: readonly StoredResult[], state: Pick<StoredResult, 'identityConflict' | 'nameShared'>, hints: WriteHint[]): Promise<void> {
  for (const row of rows) {
    await ctx.db.patch(row._id, { ...state, lifterId: undefined, lifterMatch: undefined, soleLifterId: undefined });
    hints.push(...resultHints(row));
    await queueRelink(ctx, normalizeName(row.name));
  }
}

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
    const isRead = (row: IncomingResult) => row.federation === federation && !row.adaptive && dates.some((date) => sameEditionDates(row.date, date));
    const stored = (
      await eventResultDocs(ctx, eventId)
    ).filter(isRead);
    const listed = stored.filter((row) => kept.has(resultKey(row)));
    const unlisted = stored.filter((row) => !listed.includes(row));
    const listedCopies = (row: StoredResult) =>
      listed.filter((other) => listedInSource(other) && normalizeName(other.name) === normalizeName(row.name) && other.age === row.age && other.date === row.date && sameResultEntry(other, row));
    const stale = unlisted.filter((row) => !waitsForPerson(row) || listedCopies(row).length > 0);
    const dropped = stale.filter((row) => !names.has(normalizeName(row.name)));
    const retitled = stale.filter((row) => names.has(normalizeName(row.name)));
    const leaving = unlisted.filter((row) => listedInSource(row) && !names.has(normalizeName(row.name)));
    if (!allowShrink && exceedsShrink(leaving.length, stored.length - retitled.length, RESULT_PRUNE_LIMIT)) {
      throw new Error(
        `refusing to delete ${leaving.length} of event ${eventId}'s ${stored.length - retitled.length} stored results no longer in its Sport80 table ` +
          `(${leaving.slice(0, 10).map((row) => row.name).join(', ')}${leaving.length > 10 ? ', …' : ''}). ` +
          `If Sport80 really dropped them: npx convex run scrapers/sport80:run '{"federation":"${federation}","only":["${sourceIdOf(eventId)}"],"years":[${dates[0]?.slice(0, 4) ?? ''}],"allowShrink":true}' (add --prod for production)`,
      );
    }
    await forgetUnlisted(ctx, eventId, (row) => !isRead(row) || kept.has(resultKey(row)));
    const hints: WriteHint[] = [];
    for (const row of unlisted) {
      const lacksAnswer = (copy: StoredResult) => !matchedByHandBefore(copy) || (saysNameShared(row) && unresolvedResult(copy) && !saysNameShared(copy));
      if (matchedByHandBefore(row)) await askAbout(ctx, listedCopies(row).filter(lacksAnswer), { identityConflict: 'reopened', nameShared: saysNameShared(row) || undefined }, hints);
      if (listedInSource(row) && !stale.includes(row)) await markUnmatched(ctx, row, hints);
    }
    const deleted = await deleteResultRows(ctx, [...dropped, ...retitled].slice(0, RESULT_PRUNE_BATCH), hints);
    return { deleted, remaining: stale.length - deleted, unresolved: unlisted.length - stale.length };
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

export type LifterSightingRow = Infer<typeof lifterSightingArg>;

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
    for (const registration of await registrationsOfMember(ctx, memberId)) meets.add(registration.meet);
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

async function markUnmatched(ctx: MutationCtx, row: StoredResult, hints: WriteHint[]): Promise<void> {
  await ctx.db.patch(row._id, { identityConflict: 'unmatched', handMatched: matchedByHandBefore(row) || undefined, nameShared: saysNameShared(row) || undefined, soleLifterId: undefined, lifterId: undefined, lifterMatch: undefined });
  hints.push(...resultHints(row));
  await queueRelink(ctx, normalizeName(row.name));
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
    const byAthlete = groupBy(await shownSightings(ctx, sightings), (sighting) => sighting.athleteId);
    let inserted = 0;
    let updated = 0;
    let unchanged = 0;
    const changedKeys = new Set<string>();
    const membersToRefresh = new Set<string>();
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
      if (stored !== null && stored.nameKey !== merged.nameKey) {
        await recordLifterName(ctx, stored.nameKey, athleteId);
        for (const membership of await membershipsOfLifter(ctx, athleteId)) membersToRefresh.add(membership);
      }
      if (stored !== null && (stored.nameKey !== merged.nameKey || stored.gender !== merged.gender || stored.birthYear !== merged.birthYear)) {
        for (const nameKey of await namesOfLifter(ctx, athleteId)) changedKeys.add(nameKey);
      }
      const memberships = new Set(list.map((sighting) => sighting.membership).filter((m): m is string => m !== null));
      for (const membership of memberships) if (await recordMembership(ctx, membership, athleteId)) membersToRefresh.add(membership);
    }
    const meetHints = await memberMeetHints(ctx, membersToRefresh);
    if (meetHints.length > 0) await recordWrite(ctx, 'athletes', meetHints);
    if (queueRelinks !== false) for (const nameKey of changedKeys) await queueRelink(ctx, nameKey);
    return { inserted, updated, unchanged, changedKeys: [...changedKeys] };
  },
});

export const MAX_LINK_NAMES = 50;

const sourceResultArg = liftingResult.pick('date', 'meet', ...RESULT_COLUMNS).extend({ age: v.string() });

const nameToLink = v.object({
  nameKey: v.string(),
  histories: v.optional(v.array(v.object({ athleteId: v.string(), results: v.array(sourceResultArg) }))),
});

const RELEASES_A_CALL = 8;

async function releaseWithheld(ctx: MutationCtx, suppressed: readonly SuppressedAthlete[], withheld: readonly WithheldResult[], lifters: readonly Doc<'lifters'>[], sources: SourceHistories | null, most: number): Promise<{ released: number; waiting: number }> {
  const sorted = sortWithheld(suppressed, withheld, lifters, sources);
  const releasing = sorted.released.slice(0, most);
  for (const { held, owner } of releasing) {
    if (owner !== undefined) await recordLifterName(ctx, held.nameKey, owner);
    const storedMatches = (matches: StoredResult[]) => matches.filter((old) => (owner === undefined || old.lifterId === undefined ? sameResultValues(old, held.row) : old.lifterId === owner));
    const isRival = (old: StoredResult) => owner === undefined && old.identityConflict !== 'unmatched' && !sameResultValues(old, held.row);
    await writeResults(ctx, [held.row], { allowShrink: true, personKnown: true, storedMatches, isRival });
    await ctx.db.delete(held._id);
  }
  await forgetWithheld(ctx, sorted, suppressed);
  return { released: releasing.length, waiting: withheld.length - releasing.length - sorted.dropped.length - sorted.expired.length };
}

export const linkLifterResults = internalMutation({
  args: { names: v.array(nameToLink), dryRun: v.optional(v.boolean()) },
  handler: async (ctx, { names, dryRun }) => {
    if (names.length > MAX_LINK_NAMES) throw new Error(`at most ${MAX_LINK_NAMES} names a call, got ${names.length}`);
    const counts = { history: 0, fit: 0, unlinked: 0, changed: 0 };
    const stale: string[] = [];
    const suppressed = await suppressedAthletes(ctx);
    let releases = 0;
    for (const { nameKey, histories } of names) {
      const withheld = await withheldUnder(ctx, nameKey);
      let lifters = await candidateLifters(ctx, nameKey);
      const judges = withheld.length > 0 ? await withRespelledNamesakes(ctx, nameKey, lifters, suppressed) : lifters;
      let rows = await rowsOfName(ctx, nameKey);
      let sources: SourceHistories | null = null;
      if (needsSourceHistories(judges.length, withheld.length > 0 || rows.some(isSport80Result))) {
        const given = new Map((histories ?? []).map((history) => [history.athleteId, history.results]));
        if (judges.some((lifter) => !given.has(lifter.athleteId))) {
          stale.push(nameKey);
          continue;
        }
        sources = given;
      }
      let stillWithheld = 0;
      if (withheld.length > 0 && !dryRun) {
        const { released, waiting } = await releaseWithheld(ctx, suppressed, withheld, judges, sources, RELEASES_A_CALL - releases);
        releases += released;
        stillWithheld = waiting;
        rows = await rowsOfName(ctx, nameKey);
        if (judges.length > lifters.length) lifters = await candidateLifters(ctx, nameKey);
      }
      const hints: WriteHint[] = [];
      const { eligible, links, asked, soles, removed, waiting } = linksForStoredResults(suppressed, rows, lifters, sources);
      rows = eligible;
      counts.changed += removed.length;
      rows.forEach((row, index) => {
        const link = links[index] ?? null;
        if (link?.lifterMatch !== 'manual') counts[link?.lifterMatch ?? 'unlinked'] += 1;
        if (sameLink(row, link, soles[index])) return;
        counts.changed += 1;
        hints.push(...resultHints(row));
      });
      if (!dryRun) {
        if (removed.length > 0) await deleteResultRows(ctx, removed);
        if (waiting.length > 0) stillWithheld += (await withholdResults(ctx, waiting, suppressed)).length;
        await askAbout(ctx, rows.filter((_, index) => asked[index]), { identityConflict: 'reopened' }, hints);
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
      const listed = (row: StoredResult) => row.identityConflict !== undefined && listedInSource(row) && isSport80Result(row);
      if (stillWithheld > 0 || rows.some((row, index) => !links[index] && ((row.lifterMatch !== undefined && isSport80Result(row)) || listed(row)))) await ctx.db.insert('lifter_relinks', { nameKey });
    }
    return { ...counts, stale };
  },
});

export const markSoleLifterRows = internalMutation({
  args: { names: v.array(v.string()) },
  handler: async (ctx, { names }): Promise<number> => {
    if (names.length > MAX_LINK_NAMES) throw new Error(`at most ${MAX_LINK_NAMES} names a call, got ${names.length}`);
    const suppressed = await suppressedAthletes(ctx);
    let marked = 0;
    for (const nameKey of names) marked += await markSoleLifters(ctx, nameKey, suppressed);
    return marked;
  },
});

export async function markSoleLifters(ctx: MutationCtx, nameKey: string, suppressed: readonly SuppressedAthlete[]): Promise<number> {
  const rows = await rowsOfName(ctx, nameKey);
  const lifters = await candidateLifters(ctx, nameKey);
  const soles = soleLifterIds(rows, rows.map((row) => row.lifterId), lifters.filter((lifter) => !isSuppressed(suppressed, lifter)));
  const changed = rows.flatMap((row, index) => (row.soleLifterId === soles[index] ? [] : [{ row, soleLifterId: soles[index] }]));
  if (changed.length === 0) return 0;
  for (const { row, soleLifterId } of changed) await ctx.db.patch(row._id, { soleLifterId });
  await writeHistories(ctx, [nameKey]);
  await recordWrite(ctx, 'lifting_results', changed.flatMap(({ row }) => resultHints(row)));
  return changed.length;
}
