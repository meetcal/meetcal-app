import type { Infer } from 'convex/values';
import type { Doc } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import type { withheldResultFields } from '../schema';
import { readAll, WITHHELD_RESULTS_OF_NAME_MAX } from './boundedRead';
import { DAY_MS, sameEditionDates } from './dates';
import { groupBy } from './groupBy';
import { isSport80Result, linkFor, type LifterFacts, type SourceHistories } from './lifters';
import { eventResultDocs } from './meetReads';
import { normalizeName } from './names';
import { resultKey, sameResultValues } from './results';
import { isSuppressed, kept, resultPerson, standingOf, suppressedAthletes, type SuppressedAthlete } from './suppression';

export const WITHHELD_FOR_MS = 14 * DAY_MS;

type SourceRow = Infer<typeof withheldResultFields.row>;

export const awaitsItsPerson = (suppressed: readonly SuppressedAthlete[], row: Doc<'lifting_results'> | SourceRow): boolean =>
  isSport80Result(row) && standingOf(suppressed, resultPerson(row)) === 'maybe-namesake';

export async function withheldUnder(ctx: QueryCtx, nameKey: string): Promise<Doc<'withheld_results'>[]> {
  return await readAll(ctx.db.query('withheld_results').withIndex('by_nameKey', (q) => q.eq('nameKey', nameKey)), WITHHELD_RESULTS_OF_NAME_MAX, 'withheld results of one name');
}

export async function withholdResults(ctx: MutationCtx, rows: readonly SourceRow[]): Promise<string[]> {
  const byName = groupBy(rows, (row) => normalizeName(row.name));
  for (const [nameKey, named] of byName) {
    const held = (await withheldUnder(ctx, nameKey)).map(({ row }) => row);
    for (const row of named) {
      if (held.some((other) => other.eventId === row.eventId && other.date === row.date && resultKey(other) === resultKey(row) && sameResultValues(other, row))) continue;
      await ctx.db.insert('withheld_results', { nameKey, row, heldAt: Date.now() });
      held.push(row);
    }
  }
  return [...byName.keys()];
}

async function knownNamesakes(ctx: QueryCtx, suppressed: readonly SuppressedAthlete[], waiting: readonly SourceRow[]): Promise<Set<SourceRow>> {
  const known = new Set<SourceRow>();
  for (const [eventId, rows] of groupBy(waiting, (row) => row.eventId)) {
    const stored = (await eventResultDocs(ctx, eventId)).filter((old) => (old.lifterId ?? old.soleLifterId) !== undefined && !isSuppressed(suppressed, resultPerson(old)));
    for (const row of rows) {
      const samePlace = (other: SourceRow) => resultKey(other) === resultKey(row) && sameEditionDates(other.date, row.date);
      const isOnlyOne = rows.filter(samePlace).length === 1;
      if (stored.some((old) => samePlace(old) && (isOnlyOne || sameResultValues(old, row)))) known.add(row);
    }
  }
  return known;
}

export async function sortedBySuppression<Row extends SourceRow>(ctx: QueryCtx, received: readonly Row[]): Promise<{ shown: Row[]; withheld: Row[] }> {
  const suppressed = await suppressedAthletes(ctx);
  const waiting = received.filter((row) => awaitsItsPerson(suppressed, row));
  const namesakes = await knownNamesakes(ctx, suppressed, waiting);
  const withheld = waiting.filter((row) => !namesakes.has(row));
  const shown = kept(received, (row) => namesakes.has(row) || !isSuppressed(suppressed, resultPerson(row)), 'result(s)');
  return { shown, withheld };
}

type Sorted = { released: Doc<'withheld_results'>[]; dropped: Doc<'withheld_results'>[] };

export async function sortWithheld(ctx: QueryCtx, withheld: readonly Doc<'withheld_results'>[], lifters: readonly LifterFacts[], sources: SourceHistories | null): Promise<Sorted> {
  const suppressed = await suppressedAthletes(ctx);
  const sorted: Sorted = { released: [], dropped: [] };
  for (const held of withheld) {
    const owner = linkFor({ ...held.row, identityConflict: 'waiting' }, lifters, sources)?.lifterId;
    const standing = standingOf(suppressed, { ...resultPerson(held.row), athleteId: owner });
    if (standing === 'shown') sorted.released.push(held);
    else if (standing === 'suppressed' || Date.now() - held.heldAt > WITHHELD_FOR_MS) sorted.dropped.push(held);
  }
  return sorted;
}
