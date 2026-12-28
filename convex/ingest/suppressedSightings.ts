import { internal } from '../_generated/api';
import type { MutationCtx } from '../_generated/server';
import { isSuppressed, suppressedAthletes, suppressionNameKey } from '../lib/suppression';
import type { LifterSightingRow } from './results';

const sightingPerson = ({ athleteId, membership, name, gender, birthYear }: LifterSightingRow) => ({
  name,
  athleteId,
  memberId: membership ?? undefined,
  gender: gender ?? undefined,
  birthYear: birthYear ?? undefined,
});

export async function shownSightings(ctx: MutationCtx, sightings: readonly LifterSightingRow[]): Promise<LifterSightingRow[]> {
  const suppressed = await suppressedAthletes(ctx);
  const shown = sightings.filter((sighting) => !isSuppressed(suppressed, sightingPerson(sighting)));
  for (const { _id: id, nameKeys, memberIds, athleteIds, otherAthleteIds } of suppressed) {
    const own = sightings.filter((sighting) => athleteIds.includes(sighting.athleteId));
    const names = [...new Set(own.map((sighting) => sighting.name))].filter((name) => !nameKeys.includes(suppressionNameKey(name)));
    const numbers = [...new Set(own.flatMap(({ membership }) => (membership === null || memberIds.includes(membership) ? [] : [membership])))];
    if (names.length > 0 || numbers.length > 0) await ctx.scheduler.runAfter(0, internal.athleteSuppression.followIdentity, { id, names, memberIds: numbers });
    const namesakes = shown.filter((sighting) => nameKeys.includes(suppressionNameKey(sighting.name)) && !otherAthleteIds.includes(sighting.athleteId));
    if (namesakes.length > 0) await ctx.db.patch(id, { otherAthleteIds: [...new Set([...otherAthleteIds, ...namesakes.map((sighting) => sighting.athleteId)])] });
  }
  return shown;
}
