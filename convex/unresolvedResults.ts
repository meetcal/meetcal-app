import * as Effect from 'effect/Effect';
import { v } from 'convex/values';
import { internal } from './_generated/api';
import type { Doc } from './_generated/dataModel';
import { internalAction, internalMutation, internalQuery, type ActionCtx, type MutationCtx } from './_generated/server';
import { deleteResultRows, markSoleLifters, queueRelink, resultHints, repeatsWaitingResult } from './ingest';
import { recordWrite } from './ingest/hints';
import { sourcesFailed } from './lib/cronAlerts';
import { DAY_MS, sameEditionDates } from './lib/dates';
import { attempting, runHandler } from './lib/effects';
import { writeHistories } from './lib/history';
import { candidateLifters, rowsOfName } from './lib/lifterCandidates';
import { fitsDivision, liftersForResult } from './lib/lifters';
import { eventResultDocs } from './lib/meetReads';
import { normalizeName } from './lib/names';
import { AMBIGUOUS_RESULTS_STEPS, editionItRepeats, resultKey, sameResultValues, saysNameShared, unresolvedResult, type ResultValues } from './lib/results';
import { isSuppressed, resultPerson, suppressedAthletes, type SuppressedAthlete } from './lib/suppression';
import { RESULT_COLUMNS } from './lib/shrinkGuard';

export const UNRESOLVED_PAGE_ROWS = 1000;
const NEAREST_RESULTS = 3;
export const ALERT_MEETS = 30;

type StoredResult = Doc<'lifting_results'>;

const decidedByHand = (row: StoredResult) => row.lifterMatch === 'manual';

const personSettles = (row: StoredResult) => unresolvedResult(row) || decidedByHand(row);

const valuesOf = (row: StoredResult): ResultValues => Object.fromEntries(RESULT_COLUMNS.flatMap((column) => (row[column] === undefined ? [] : [[column, row[column]]])));

function nearestResults(row: StoredResult, held: readonly StoredResult[]) {
  const daysApart = (other: StoredResult) => Math.abs(Date.parse(other.date) - Date.parse(row.date)) / DAY_MS;
  return [...held]
    .sort((a, b) => Number(sameResultValues(b, row)) - Number(sameResultValues(a, row)) || daysApart(a) - daysApart(b))
    .slice(0, NEAREST_RESULTS)
    .map((other) => ({ meet: other.meet, date: other.date, division: other.age ?? null, sameValues: sameResultValues(other, row), ...valuesOf(other) }));
}

export const page = internalQuery({
  args: { cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { cursor }): Promise<{ rows: { eventId: string; meet: string }[]; cursor: string; isDone: boolean }> => {
    const read = await ctx.db
      .query('lifting_results')
      .withIndex('by_identityConflict', (q) => q.gt('identityConflict', undefined))
      .paginate({ cursor, numItems: UNRESOLVED_PAGE_ROWS });
    return { rows: read.page.filter(unresolvedResult).map(({ eventId, meet }) => ({ eventId, meet })), cursor: read.continueCursor, isDone: read.isDone };
  },
});

export const ofEvent = internalQuery({
  args: { eventId: v.string() },
  handler: async (ctx, { eventId }) => {
    const asked = (await eventResultDocs(ctx, eventId)).filter(personSettles);
    const evidence = [];
    for (const row of asked) {
      const nameKey = normalizeName(row.name);
      const named = await rowsOfName(ctx, nameKey);
      const lifters = liftersForResult(row, await candidateLifters(ctx, nameKey));
      const original = editionItRepeats(row, named);
      const repeated = original && `repeats ${original.meet} of ${original.date}`;
      evidence.push({
        resultId: row._id,
        meet: row.meet,
        date: row.date,
        name: row.name,
        division: row.age ?? null,
        federation: row.federation ?? null,
        ...valuesOf(row),
        state: decidedByHand(row) ? [`matched to ${row.lifterId ?? 'name'}`, repeated].filter(Boolean).join(', ') : row.identityConflict === 'unmatched' ? 'left the table' : (repeated ?? 'undecided'),
        candidates: lifters.map((lifter) => {
          const held = named.filter((other) => other._id !== row._id && other.lifterId === lifter.athleteId);
          return {
            athleteId: lifter.athleteId,
            gender: lifter.gender ?? null,
            birthYear: lifter.birthYear ?? null,
            club: lifter.club ?? null,
            fitsDivision: fitsDivision(row, lifter),
            results: held.length,
            nearest: nearestResults(row, held),
          };
        }),
      });
    }
    return evidence;
  },
});

async function refresh(ctx: MutationCtx, row: StoredResult, suppressed: readonly SuppressedAthlete[]): Promise<void> {
  const nameKey = normalizeName(row.name);
  await markSoleLifters(ctx, nameKey, suppressed);
  await writeHistories(ctx, [nameKey]);
  await recordWrite(ctx, 'lifting_results', resultHints(row));
}

async function resultToSettle(ctx: MutationCtx, resultId: StoredResult['_id']): Promise<StoredResult> {
  const row = await ctx.db.get(resultId);
  if (row === null) throw new Error(`no result ${resultId} is stored`);
  if (row.lifterMatch === 'history') throw new Error(`result ${resultId} is already settled: Sport80 lists it for lifter ${row.lifterId}`);
  return row;
}

export const match = internalMutation({
  args: { resultId: v.id('lifting_results'), to: v.string() },
  handler: async (ctx, { resultId, to }): Promise<{ matched: string | null }> => {
    const row = await resultToSettle(ctx, resultId);
    if (row.identityConflict === 'unmatched') throw new Error(`the source no longer lists result ${resultId}: remove it with unresolvedResults:remove, or read its meet again`);
    const suppressed = await suppressedAthletes(ctx);
    const target = to === 'name' || to === 'undecided' ? undefined : to;
    if (isSuppressed(suppressed, { ...resultPerson(row), athleteId: target })) throw new Error('Cannot assign a result to a suppressed athlete');
    if (to === 'undecided') {
      await ctx.db.patch(row._id, { lifterId: undefined, lifterMatch: undefined, soleLifterId: undefined, identityConflict: 'reopened', nameShared: saysNameShared(row) || undefined });
      await queueRelink(ctx, normalizeName(row.name));
      await refresh(ctx, row, suppressed);
      return { matched: null };
    }
    const original = editionItRepeats(row, await rowsOfName(ctx, normalizeName(row.name)));
    if (original) throw new Error(`result ${resultId} repeats the one stored for ${original.meet} of ${original.date}, so a match would count it twice: remove it with unresolvedResults:remove`);
    const candidates = liftersForResult(row, await candidateLifters(ctx, normalizeName(row.name))).map((lifter) => lifter.athleteId);
    if (to !== 'name' && !candidates.includes(to)) {
      throw new Error(`${to} is no lifter of this result's name and federation: pass ${[...candidates, '"name"', '"undecided"'].join(', ')}`);
    }
    await ctx.db.patch(row._id, { lifterId: to === 'name' ? undefined : to, lifterMatch: 'manual', soleLifterId: undefined, nameShared: undefined });
    await refresh(ctx, row, suppressed);
    return { matched: to };
  },
});

export const remove = internalMutation({
  args: { resultId: v.id('lifting_results') },
  handler: async (ctx, { resultId }): Promise<{ deleted: number }> => {
    const row = await resultToSettle(ctx, resultId);
    const nameKey = normalizeName(row.name);
    const repeats = personSettles(row) && editionItRepeats(row, await rowsOfName(ctx, nameKey)) !== undefined;
    if (row.identityConflict !== 'unmatched' && !repeats) throw new Error(`the source still lists result ${resultId}, so its next read would store it again: match it instead`);
    const deleted = await deleteResultRows(ctx, [row]);
    const named = (await eventResultDocs(ctx, row.eventId)).filter((other) => normalizeName(other.name) === nameKey);
    const edition = named.filter((other) => sameEditionDates(other.date, row.date));
    const alone = edition.filter((other) => !named.some((twin) => twin !== other && resultKey(twin) === resultKey(other) && sameEditionDates(twin.date, other.date)));
    const released = alone.filter((only) => only.identityConflict === 'collision' && !repeatsWaitingResult(only, named));
    if (released.length === 0) return { deleted };
    const suppressed = await suppressedAthletes(ctx);
    await queueRelink(ctx, nameKey);
    for (const only of released) {
      const alsoRepeats = unresolvedResult(only) && editionItRepeats(only, await rowsOfName(ctx, nameKey)) !== undefined;
      await ctx.db.patch(only._id, { identityConflict: alsoRepeats ? 'waiting' : undefined });
      await refresh(ctx, only, suppressed);
    }
    return { deleted };
  },
});

const countUnresolved = Effect.fnUntraced(function* (ctx: Pick<ActionCtx, 'runQuery'>) {
  const events = new Map<string, { eventId: string; meet: string; count: number }>();
  let cursor: string | null = null;
  for (;;) {
    const position = { cursor };
    const read: { rows: { eventId: string; meet: string }[]; cursor: string; isDone: boolean } = yield* attempting(() => ctx.runQuery(internal.unresolvedResults.page, position));
    for (const { eventId, meet } of read.rows) {
      const key = JSON.stringify([eventId, meet]);
      events.set(key, { eventId, meet, count: (events.get(key)?.count ?? 0) + 1 });
    }
    if (read.isDone) break;
    cursor = read.cursor;
  }
  if (events.size === 0) return { unresolved: 0 };
  const meets = [...events.values()];
  const total = (listed: typeof meets) => listed.reduce((sum, { count }) => sum + count, 0);
  const failures = meets.slice(0, ALERT_MEETS).map(({ eventId, meet, count }) => ({ source: `${meet} (event ${eventId}), ${count} unresolved`, error: 'no lifter matched' }));
  const rest = meets.slice(ALERT_MEETS);
  if (rest.length > 0) failures.push({ source: `${rest.length} more meet(s), ${total(rest)} unresolved`, error: 'left out of this list' });
  return yield* Effect.fail(sourcesFailed(`unresolved-results: ${total(meets)} result(s) of ${meets.length} meet(s) have no lifter matched; ${AMBIGUOUS_RESULTS_STEPS}`, failures));
});

export const health = internalAction({
  args: {},
  handler: (ctx): Promise<{ unresolved: number }> => runHandler(countUnresolved(ctx)),
});
