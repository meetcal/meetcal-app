import { internal } from '../_generated/api';
import type { MutationCtx } from '../_generated/server';
import { candidateLifters } from '../lib/lifterCandidates';
import { normalizeName } from '../lib/names';
import { athleteOf, isSuppressed, suppressedAthletes, suppressionNameKey, type ListedAthlete } from '../lib/suppression';
import type { LifterSightingRow } from './results';

const sightingPerson = ({ athleteId, membership, name, gender, birthYear }: LifterSightingRow) => ({
  name,
  athleteId,
  memberId: membership ?? undefined,
  gender: gender ?? undefined,
  birthYear: birthYear ?? undefined,
});

const newTo = (known: readonly string[], found: readonly string[]) => [...new Set(found)].filter((value) => !known.includes(value));

async function followIdentity(ctx: MutationCtx, listed: ListedAthlete, own: readonly LifterSightingRow[]): Promise<void> {
  if (own.length === 0) return;
  const { nameKeys, memberIds, athleteIds, otherAthleteIds } = listed;
  const names = [...new Set(own.map(({ name }) => name))].filter((name) => !nameKeys.includes(suppressionNameKey(name)));
  const numbers = newTo(memberIds, own.flatMap(({ membership }) => (membership === null ? [] : [membership])));
  if (names.length === 0 && numbers.length === 0 && !listed.sweepDue) return;
  const candidates = [];
  for (const name of names) candidates.push(...(await candidateLifters(ctx, normalizeName(name))));
  await ctx.db.patch(listed._id, {
    nameKeys: [...nameKeys, ...newTo(nameKeys, names.map(suppressionNameKey))],
    memberIds: [...memberIds, ...numbers],
    otherAthleteIds: [...otherAthleteIds, ...newTo([...athleteIds, ...otherAthleteIds], candidates.map(({ athleteId }) => athleteId))],
    sweepDue: true,
  });
  await ctx.scheduler.runAfter(0, internal.athleteSuppression.finishRemoval, { id: listed._id });
}

async function recordNamesakes(ctx: MutationCtx, listed: ListedAthlete, sightings: readonly LifterSightingRow[], shown: readonly LifterSightingRow[]): Promise<void> {
  const { otherAthleteIds, unsureAthleteIds = [] } = listed;
  const namesakes = newTo(otherAthleteIds, shown.filter(({ name }) => listed.nameKeys.includes(suppressionNameKey(name))).map(({ athleteId }) => athleteId));
  const mistakable = sightings.filter((sighting) => !listed.athleteIds.includes(sighting.athleteId) && isSuppressed([athleteOf(listed)], sightingPerson(sighting)));
  const unsure = newTo(unsureAthleteIds, mistakable.map(({ athleteId }) => athleteId));
  if (unsure.length > 0) console.warn(`Sport80 id(s) ${unsure.join(', ')} left out: they may be suppressed athlete ${listed._id} or a namesake`);
  if (namesakes.length > 0) await ctx.db.patch(listed._id, { otherAthleteIds: [...otherAthleteIds, ...namesakes] });
  if (unsure.length > 0) await ctx.db.patch(listed._id, { unsureAthleteIds: [...unsureAthleteIds, ...unsure] });
}

export async function shownSightings(ctx: MutationCtx, sightings: readonly LifterSightingRow[]): Promise<LifterSightingRow[]> {
  const suppressed = await suppressedAthletes(ctx);
  const shown = sightings.filter((sighting) => !isSuppressed(suppressed, sightingPerson(sighting)));
  for (const listed of suppressed) {
    await recordNamesakes(ctx, listed, sightings, shown);
    const current = (await ctx.db.get(listed._id)) ?? listed;
    await followIdentity(ctx, current, sightings.filter(({ athleteId }) => listed.athleteIds.includes(athleteId)));
  }
  return shown;
}
