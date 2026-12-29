import type { Infer } from 'convex/values';
import type { Doc } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import type { withheldResultFields } from '../schema';
import { readAll, WITHHELD_RESULTS_OF_EVENT_MAX, WITHHELD_RESULTS_OF_NAME_MAX } from './boundedRead';
import { DAY_MS, sameEditionDates } from './dates';
import { groupBy } from './groupBy';
import { canonicalJson } from './json';
import { isSport80Result, linkFor, sharedByHand, soleLifterIds, type LifterFacts, type LifterLink, type SourceHistories } from './lifters';
import { eventResultDocs } from './meetReads';
import { namesOfLifter } from './lifterCandidates';
import { lifterById } from './lifterHistory';
import { normalizeName } from './names';
import { listedInSource, resultKey, sameResultValues } from './results';
import { sha256Hex } from './tokens';
import { isSuppressed, kept, resultPerson, standingOf, suppressedAthletes, suppressionNameKey, type SuppressedAthlete } from './suppression';

export const WITHHELD_FOR_MS = 14 * DAY_MS;

type SourceRow = NonNullable<Infer<typeof withheldResultFields.row>>;

export type WithheldResult = Doc<'withheld_results'> & { row: SourceRow };

export const samePlace = (a: SourceRow, b: SourceRow): boolean => a.eventId === b.eventId && resultKey(a) === resultKey(b) && sameEditionDates(a.date, b.date);

const isWaiting = (held: Doc<'withheld_results'>): held is WithheldResult => held.row !== undefined;

const namesakesOf = (suppressed: readonly SuppressedAthlete[], name: string): string[] => {
  const spelled = suppressionNameKey(name);
  return suppressed.filter(({ nameKeys }) => nameKeys.includes(spelled)).flatMap(({ otherAthleteIds }) => otherAthleteIds);
};

function fingerprintOf(suppressed: readonly SuppressedAthlete[], row: SourceRow): Promise<string> {
  const namesakes = namesakesOf(suppressed, row.name);
  return sha256Hex(canonicalJson({ row, namesakes: namesakes.sort() }));
}

export const awaitsItsPerson = (suppressed: readonly SuppressedAthlete[], row: Doc<'lifting_results'> | SourceRow): boolean =>
  isSport80Result(row) && !('identityConflict' in row && row.identityConflict === 'unmatched') && standingOf(suppressed, resultPerson(row)) === 'maybe-namesake';

async function everWithheldUnder(ctx: QueryCtx, nameKey: string): Promise<Doc<'withheld_results'>[]> {
  return await readAll(ctx.db.query('withheld_results').withIndex('by_nameKey', (q) => q.eq('nameKey', nameKey)), WITHHELD_RESULTS_OF_NAME_MAX, 'withheld results of one name');
}

export async function withheldUnder(ctx: QueryCtx, nameKey: string): Promise<WithheldResult[]> {
  return (await everWithheldUnder(ctx, nameKey)).filter(isWaiting);
}

export async function withRespelledNamesakes(ctx: QueryCtx, nameKey: string, candidates: readonly Doc<'lifters'>[], suppressed: readonly SuppressedAthlete[]): Promise<Doc<'lifters'>[]> {
  const spelled = suppressionNameKey(nameKey);
  const known = new Set(candidates.map(({ athleteId }) => athleteId));
  const found = [...candidates];
  for (const athleteId of new Set(namesakesOf(suppressed, nameKey))) {
    if (known.has(athleteId)) continue;
    const names = await namesOfLifter(ctx, athleteId);
    if (!names.some((name) => suppressionNameKey(name) === spelled)) continue;
    const namesake = await lifterById(ctx, athleteId);
    if (namesake) found.push(namesake);
  }
  return found;
}

export async function withholdResults(ctx: MutationCtx, rows: readonly SourceRow[], listed?: readonly SuppressedAthlete[]): Promise<string[]> {
  if (rows.length === 0) return [];
  const suppressed = listed ?? await suppressedAthletes(ctx);
  const byName = groupBy(rows, (row) => normalizeName(row.name));
  for (const [nameKey, named] of byName) {
    const before = await everWithheldUnder(ctx, nameKey);
    const held = before.filter(isWaiting).map(({ row }) => row);
    const judged = new Set(before.map((result) => result.judged));
    for (const row of named) {
      if (judged.has(await fingerprintOf(suppressed, row))) continue;
      if (held.some((other) => other.date === row.date && samePlace(other, row) && sameResultValues(other, row))) continue;
      await ctx.db.insert('withheld_results', { nameKey, eventId: row.eventId, row, heldAt: Date.now() });
      held.push(row);
    }
  }
  return [...byName.keys()];
}

async function forgetWaitingOf(ctx: MutationCtx, eventId: string, isGone: (row: SourceRow) => boolean): Promise<void> {
  const ofEvent = await readAll(ctx.db.query('withheld_results').withIndex('by_eventId', (q) => q.eq('eventId', eventId)), WITHHELD_RESULTS_OF_EVENT_MAX, 'withheld results of one event');
  for (const { _id, row } of ofEvent.filter(isWaiting)) if (isGone(row)) await ctx.db.delete(_id);
}

export async function forgetCorrected(ctx: MutationCtx, received: readonly SourceRow[]): Promise<void> {
  for (const [eventId, listed] of groupBy(received, (row) => row.eventId)) {
    await forgetWaitingOf(ctx, eventId, (held) => {
      const inPlace = listed.filter((row) => samePlace(row, held));
      return inPlace.length > 0 && !inPlace.some((row) => row.date === held.date && sameResultValues(row, held));
    });
  }
}

export const forgetUnlisted = (ctx: MutationCtx, eventId: string, isListed: (row: SourceRow) => boolean): Promise<void> =>
  forgetWaitingOf(ctx, eventId, (held) => !isListed(held));

async function knownNamesakes(ctx: QueryCtx, suppressed: readonly SuppressedAthlete[], waiting: readonly SourceRow[]): Promise<Set<SourceRow>> {
  const known = new Set<SourceRow>();
  for (const [eventId, rows] of groupBy(waiting, (row) => row.eventId)) {
    const stored = (await eventResultDocs(ctx, eventId)).filter((old) => old.lifterId !== undefined && !isSuppressed(suppressed, resultPerson(old)));
    for (const row of rows) {
      const holdsPlaceAlone = !isSport80Result(row) && rows.filter((other) => samePlace(other, row)).length === 1;
      if (stored.some((old) => samePlace(old, row) && (holdsPlaceAlone || sameResultValues(old, row)))) known.add(row);
    }
  }
  return known;
}

export async function sortedBySuppression<Row extends SourceRow>(ctx: QueryCtx, received: readonly Row[]): Promise<{ shown: Row[]; withheld: Row[] }> {
  const suppressed = await suppressedAthletes(ctx);
  const waiting = received.filter((row) => standingOf(suppressed, resultPerson(row)) === 'maybe-namesake');
  const namesakes = await knownNamesakes(ctx, suppressed, waiting);
  const withheld = waiting.filter((row) => isSport80Result(row) && !namesakes.has(row));
  const shown = kept(received, (row) => namesakes.has(row) || !isSuppressed(suppressed, resultPerson(row)), 'result(s)');
  return { shown, withheld };
}

type Sorted = { released: { held: WithheldResult; owner: string | undefined }[]; dropped: WithheldResult[]; expired: WithheldResult[] };

const confirmedLink = (row: SourceRow, lifters: readonly LifterFacts[], sources: SourceHistories | null) =>
  linkFor({ ...row, identityConflict: 'waiting' }, lifters, sources);

export const sourceFieldsOf = ({ _id, _creationTime, lifterId, lifterMatch, soleLifterId, identityConflict, handMatched, nameShared, nameKey, legacyId, ...fields }: Doc<'lifting_results'>) => fields;

export function linksForStoredResults(suppressed: readonly SuppressedAthlete[], rows: Doc<'lifting_results'>[], lifters: readonly LifterFacts[], sources: SourceHistories | null) {
  const eligible: Doc<'lifting_results'>[] = [];
  const removed: Doc<'lifting_results'>[] = [];
  const waiting: SourceRow[] = [];
  const fitted: LifterLink[] = [];
  for (const row of rows) {
    const standing = suppressed.length === 0 ? 'shown' : standingOf(suppressed, resultPerson(row));
    const confirm = standing === 'maybe-namesake' && listedInSource(row);
    const link = confirm ? confirmedLink(row, lifters, sources) : linkFor(row, lifters, sources);
    const next = link?.lifterId === row.lifterId || suppressed.length === 0 ? standing : standingOf(suppressed, { ...resultPerson(row), athleteId: link?.lifterId });
    const hold = next === 'maybe-namesake' && listedInSource(row) && isSport80Result(row);
    if (standing === 'suppressed' || next === 'suppressed' || hold) {
      removed.push(row);
      if (standing !== 'suppressed' && hold) waiting.push(sourceFieldsOf(row));
      continue;
    }
    eligible.push(row);
    fitted.push(link);
  }
  const relinked = eligible.map((row, index) => ({ ...row, lifterId: fitted[index]?.lifterId, lifterMatch: fitted[index]?.lifterMatch }));
  const asked = eligible.map((row, index) => fitted[index]?.lifterMatch === 'fit' && !isSport80Result(row) && fitted[index]?.lifterId !== row.lifterId && sharedByHand(row, relinked));
  const links = fitted.map((link, index) => (asked[index] ? null : link));
  const soles = soleLifterIds(relinked, links.map((link) => link?.lifterId), lifters);
  return { eligible, links, asked, soles, removed, waiting };
}

export function sortWithheld(suppressed: readonly SuppressedAthlete[], withheld: readonly WithheldResult[], lifters: readonly LifterFacts[], sources: SourceHistories | null): Sorted {
  const sorted: Sorted = { released: [], dropped: [], expired: [] };
  for (const held of withheld) {
    const owner = confirmedLink(held.row, lifters, sources)?.lifterId;
    const standing = standingOf(suppressed, { ...resultPerson(held.row), athleteId: owner });
    if (standing === 'shown') sorted.released.push({ held, owner });
    else if (standing === 'suppressed') sorted.dropped.push(held);
    else if (Date.now() - held.heldAt > WITHHELD_FOR_MS) sorted.expired.push(held);
  }
  return sorted;
}

export async function forgetWithheld(ctx: MutationCtx, { dropped, expired }: Pick<Sorted, 'dropped' | 'expired'>, suppressed: readonly SuppressedAthlete[]): Promise<void> {
  for (const { _id } of dropped) await ctx.db.delete(_id);
  if (expired.length === 0) return;
  for (const { row } of expired) console.warn(`a result of event ${row.eventId} (${row.age ?? 'no division'}, ${row.date}) is no longer kept aside: no namesake's Sport80 history lists it`);
  for (const { _id, row } of expired) await ctx.db.patch(_id, { row: undefined, eventId: undefined, judged: await fingerprintOf(suppressed, row) });
}
