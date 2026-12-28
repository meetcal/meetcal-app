import type { Infer } from 'convex/values';
import type { Doc } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import type { withheldResultFields } from '../schema';
import { readAll, WITHHELD_RESULTS_OF_NAME_MAX } from './boundedRead';
import { DAY_MS, sameEditionDates } from './dates';
import { groupBy } from './groupBy';
import { canonicalJson } from './json';
import { isSport80Result, linkFor, type LifterFacts, type SourceHistories } from './lifters';
import { eventResultDocs } from './meetReads';
import { normalizeName } from './names';
import { resultKey, sameResultValues } from './results';
import { sha256Hex } from './tokens';
import { isSuppressed, kept, resultPerson, standingOf, suppressedAthletes, suppressionNameKey, type SuppressedAthlete } from './suppression';

export const WITHHELD_FOR_MS = 14 * DAY_MS;

type SourceRow = NonNullable<Infer<typeof withheldResultFields.row>>;

export type WithheldResult = Doc<'withheld_results'> & { row: SourceRow };

const isWaiting = (held: Doc<'withheld_results'>): held is WithheldResult => held.row !== undefined;

function fingerprintOf(suppressed: readonly SuppressedAthlete[], row: SourceRow): Promise<string> {
  const namesakes = suppressed.filter(({ nameKeys }) => nameKeys.includes(suppressionNameKey(row.name))).flatMap(({ otherAthleteIds }) => otherAthleteIds);
  return sha256Hex(canonicalJson({ row, namesakes: namesakes.sort() }));
}

export const awaitsItsPerson = (suppressed: readonly SuppressedAthlete[], row: Doc<'lifting_results'> | SourceRow): boolean =>
  isSport80Result(row) && standingOf(suppressed, resultPerson(row)) === 'maybe-namesake';

async function everWithheldUnder(ctx: QueryCtx, nameKey: string): Promise<Doc<'withheld_results'>[]> {
  return await readAll(ctx.db.query('withheld_results').withIndex('by_nameKey', (q) => q.eq('nameKey', nameKey)), WITHHELD_RESULTS_OF_NAME_MAX, 'withheld results of one name');
}

export async function withheldUnder(ctx: QueryCtx, nameKey: string): Promise<WithheldResult[]> {
  return (await everWithheldUnder(ctx, nameKey)).filter(isWaiting);
}

export async function withholdResults(ctx: MutationCtx, rows: readonly SourceRow[]): Promise<string[]> {
  if (rows.length === 0) return [];
  const suppressed = await suppressedAthletes(ctx);
  const byName = groupBy(rows, (row) => normalizeName(row.name));
  for (const [nameKey, named] of byName) {
    const before = await everWithheldUnder(ctx, nameKey);
    const held = before.filter(isWaiting).map(({ row }) => row);
    const judged = new Set(before.map((result) => result.judged));
    for (const row of named) {
      if (judged.has(await fingerprintOf(suppressed, row))) continue;
      if (held.some((other) => other.eventId === row.eventId && other.date === row.date && resultKey(other) === resultKey(row) && sameResultValues(other, row))) continue;
      await ctx.db.insert('withheld_results', { nameKey, row, heldAt: Date.now() });
      held.push(row);
    }
  }
  return [...byName.keys()];
}

export async function forgetCorrected(ctx: MutationCtx, received: readonly SourceRow[]): Promise<void> {
  const suppressed = await suppressedAthletes(ctx);
  if (suppressed.length === 0) return;
  const suppressedNames = new Set(suppressed.flatMap(({ nameKeys }) => nameKeys));
  const listed = groupBy(received.filter((row) => suppressedNames.has(suppressionNameKey(row.name))), (row) => normalizeName(row.name));
  for (const [nameKey, rows] of listed) {
    for (const { _id, row: held } of await withheldUnder(ctx, nameKey)) {
      const sameEvent = rows.filter((row) => row.eventId === held.eventId && sameEditionDates(row.date, held.date));
      if (sameEvent.length > 0 && !sameEvent.some((row) => resultKey(row) === resultKey(held) && sameResultValues(row, held))) await ctx.db.delete(_id);
    }
  }
}

async function knownNamesakes(ctx: QueryCtx, suppressed: readonly SuppressedAthlete[], waiting: readonly SourceRow[]): Promise<Set<SourceRow>> {
  const known = new Set<SourceRow>();
  for (const [eventId, rows] of groupBy(waiting, (row) => row.eventId)) {
    const stored = (await eventResultDocs(ctx, eventId)).filter((old) => (old.lifterId ?? old.soleLifterId) !== undefined && !isSuppressed(suppressed, resultPerson(old)));
    for (const row of rows) {
      const samePlace = (other: SourceRow) => resultKey(other) === resultKey(row) && sameEditionDates(other.date, row.date);
      const holdsPlaceAlone = !isSport80Result(row) && rows.filter(samePlace).length === 1;
      if (stored.some((old) => samePlace(old) && (holdsPlaceAlone || sameResultValues(old, row)))) known.add(row);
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

export async function sortWithheld(ctx: QueryCtx, withheld: readonly WithheldResult[], lifters: readonly LifterFacts[], sources: SourceHistories | null): Promise<Sorted> {
  const suppressed = await suppressedAthletes(ctx);
  const sorted: Sorted = { released: [], dropped: [], expired: [] };
  for (const held of withheld) {
    const owner = linkFor({ ...held.row, identityConflict: 'waiting' }, lifters, sources)?.lifterId;
    const standing = standingOf(suppressed, { ...resultPerson(held.row), athleteId: owner });
    if (standing === 'shown') sorted.released.push({ held, owner });
    else if (standing === 'suppressed') sorted.dropped.push(held);
    else if (Date.now() - held.heldAt > WITHHELD_FOR_MS) sorted.expired.push(held);
  }
  return sorted;
}

export async function forgetWithheld(ctx: MutationCtx, { dropped, expired }: Pick<Sorted, 'dropped' | 'expired'>): Promise<void> {
  for (const { _id } of dropped) await ctx.db.delete(_id);
  if (expired.length === 0) return;
  const suppressed = await suppressedAthletes(ctx);
  for (const { _id, row } of expired) await ctx.db.patch(_id, { row: undefined, judged: await fingerprintOf(suppressed, row) });
}
