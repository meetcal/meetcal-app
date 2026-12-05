import { typedKeys } from '../lib/json';
import { MEET_ROSTER_MAX, MEET_SESSIONS_MAX, readAll } from '../lib/boundedRead';
import { v } from 'convex/values';
import { internalMutation, type MutationCtx } from '../_generated/server';
import type { Doc } from '../_generated/dataModel';
import { normalizeGender } from '../lib/normalize';
import { hasNoMemberId, ONE_OFF_MEMBER_ID, placeholderMemberId } from '../lib/memberIds';
import { normalizeName } from '../lib/names';
import { exceedsShrink } from '../lib/shrinkGuard';
import { acceptedEntries, halfSession, hasSession, rosterProblems, sameNameAndGender, sameUnnumberedLifter } from '../lib/roster';
import { athletesFields, sessionScheduleFields } from '../schema';
import { recordWrite } from './hints';
import { apiError } from '../lib/validation';
import type { PublishedSchedule } from '../lib/schedulePublishing';
import { athleteKey, type Sport80Entrant } from '../lib/scheduleBuilderTypes';
import { NO_ROSTER_CHANGES, type RosterChanges } from '../lib/scheduleRosterDiff';
import type { BuilderOptions } from '../lib/scheduleBuilderOptions';

function refuseEmptyReplace(what: string, meet: string, rows: readonly unknown[], allowEmpty: boolean | undefined): void {
  if (rows.length === 0 && !allowEmpty) {
    throw new Error(`refusing to replace ${meet}'s ${what} with an empty payload; pass '{"allowEmpty":true}' to clear it`);
  }
}

export const replaceMeetAthletes = internalMutation({
  args: { meet: v.string(), rows: v.array(v.object(athletesFields)), allowEmpty: v.optional(v.boolean()), allowUnchecked: v.optional(v.boolean()) },
  handler: async (ctx, { meet, rows, allowEmpty, allowUnchecked }) => {
    if (rows.some((row) => row.meet !== meet)) throw new Error('every row must belong to `meet`');
    refuseEmptyReplace('start list', meet, rows, allowEmpty);
    const half = rows.filter(halfSession);
    if (half.length) {
      throw new Error(
        `refusing ${meet}'s start list: ${half.length} row(s) set only one of sessionNumber and sessionPlatform, or a blank platform ` +
          `(${half.slice(0, 5).map((row) => JSON.stringify(row.name)).join(', ')}${half.length > 5 ? ', …' : ''})`,
      );
    }
    const problems = rosterProblems(rows);
    if (problems.length && !allowUnchecked) {
      throw new Error(`refusing ${meet}'s start list: ${problems.join('; ')}. If it really is so, pass '{"allowUnchecked":true}'`);
    }
    const existing = await readAll(
      ctx.db
        .query('athletes')
        .withIndex('by_meet', (q) => q.eq('meet', meet)),
      MEET_ROSTER_MAX,
      'athletes of one meet',
    );
    for (const row of existing) await ctx.db.delete(row._id);
    for (const row of rows) {
      const memberId = row.memberId.trim() === '' ? placeholderMemberId(row.name) : row.memberId;
      await ctx.db.insert('athletes', { ...row, memberId, gender: normalizeGender(row.gender) });
    }
    await bumpScheduleRevision(ctx, meet);
    await recordWrite(ctx, 'athletes', [
      { kind: 'meet', key: meet },
      { kind: 'table', key: 'athletes' },
    ]);
    return { deleted: existing.length, inserted: rows.length };
  },
});

export const replaceMeetSchedule = internalMutation({
  args: { meet: v.string(), rows: v.array(v.object(sessionScheduleFields)), allowEmpty: v.optional(v.boolean()) },
  handler: async (ctx, { meet, rows, allowEmpty }) => {
    if (rows.some((row) => row.meet !== meet)) throw new Error('every row must belong to `meet`');
    refuseEmptyReplace('schedule', meet, rows, allowEmpty);
    const existing = await readAll(
      ctx.db
        .query('session_schedule')
        .withIndex('by_meet', (q) => q.eq('meet', meet)),
      MEET_SESSIONS_MAX,
      'sessions of one meet',
    );
    for (const row of existing) await ctx.db.delete(row._id);
    for (const row of rows) await ctx.db.insert('session_schedule', row);
    await recordWrite(ctx, 'session_schedule', [{ kind: 'meet', key: meet }]);
    await bumpScheduleRevision(ctx, meet);
    return { deleted: existing.length, inserted: rows.length };
  },
});

const entryRow = v.object({
  memberId: v.string(),
  name: v.string(),
  age: v.number(),
  club: v.string(),
  gender: v.string(),
  weightClass: v.string(),
  entryTotal: v.number(),
  meet: v.string(),
  wso: v.optional(v.string()),
});

const ENTRY_PRUNE_LIMIT = { share: 0.25, min: 5 };

export function truncatedEntryRow<T extends { memberId: string; name: string; gender: string; age: number }>(
  existing: readonly T[],
  row: { memberId: string; age: number },
  nameKey: string,
  gender: string,
  incomingKeys: ReadonlySet<string>,
): T | undefined {
  const idless = hasNoMemberId(row.memberId);
  const candidates = existing.filter((a) => {
    const same = idless ? hasNoMemberId(a.memberId) && normalizeGender(a.gender) === gender && a.age === row.age : a.memberId === row.memberId;
    if (!same) return false;
    const key = normalizeName(a.name);
    return key !== '' && nameKey.startsWith(`${key} `) && !incomingKeys.has(key);
  });
  return candidates.length === 1 ? candidates[0] : undefined;
}

export const upsertEntryAthletes = internalMutation({
  args: { meet: v.string(), rows: v.array(entryRow), complete: v.optional(v.boolean()), allowShrink: v.optional(v.boolean()) },
  handler: async (ctx, { meet, rows, complete, allowShrink }) => {
    if (rows.some((row) => row.meet !== meet)) throw new Error('every row must belong to `meet`');
    const existing = await readAll(
      ctx.db
        .query('athletes')
        .withIndex('by_meet', (q) => q.eq('meet', meet)),
      MEET_ROSTER_MAX,
      'athletes of one meet',
    );
    const stored = [...existing];
    const published = existing.some(hasSession);
    const counts = { inserted: 0, updated: 0, unchanged: 0, sessionSkipped: 0, notOnStartList: 0, rejected: 0, deleted: 0 };
    const { accepted, rejected } = acceptedEntries(rows);
    counts.rejected = rejected;
    if (counts.rejected) console.warn(`upsertEntryAthletes: ${meet}: ${counts.rejected} placeholder row(s) not stored`);
    const incomingKeys = new Set(accepted.map((row) => normalizeName(row.name)));
    const claimed = new Set<string>();
    const oneOffIds = new Map<string, boolean>();
    const isOneOff = async (memberId: string) => {
      if (!ONE_OFF_MEMBER_ID.test(memberId)) return false;
      if (!oneOffIds.has(memberId)) {
        const elsewhere = await ctx.db
          .query('athletes')
          .withIndex('by_memberId', (q) => q.eq('memberId', memberId))
          // oxlint-disable-next-line convex/no-filter-in-query -- reads one member id's few registrations for one held at another meet
          .filter((q) => q.neq(q.field('meet'), meet))
          .first();
        oneOffIds.set(memberId, elsewhere === null);
      }
      return oneOffIds.get(memberId)!;
    };
    const unclaimed = (a: Doc<'athletes'>) => !claimed.has(a._id);
    for (const row of accepted) {
      const gender = normalizeGender(row.gender);
      const nameKey = normalizeName(row.name);
      const idless = hasNoMemberId(row.memberId);
      let match: Doc<'athletes'> | undefined;
      if (idless) {
        const sameName = existing.filter((a) => unclaimed(a) && sameNameAndGender(a, row));
        match = sameName.find((a) => hasNoMemberId(a.memberId));
        for (const a of sameName) {
          if (match) break;
          if (a.age === row.age && (await isOneOff(a.memberId))) match = a;
        }
      } else {
        match = existing.find((a) => unclaimed(a) && a.memberId === row.memberId && normalizeName(a.name) === nameKey);
      }
      match ??= truncatedEntryRow(existing.filter(unclaimed), row, nameKey, gender, incomingKeys);
      if (!match && !idless) {
        const renamed = existing.filter((a) => unclaimed(a) && !hasSession(a) && a.memberId === row.memberId && !incomingKeys.has(normalizeName(a.name)));
        if (renamed.length === 1) match = renamed[0];
      }
      if (!match && !idless) {
        const minted: Doc<'athletes'>[] = [];
        for (const a of existing) {
          if (!unclaimed(a) || hasSession(a) || !sameNameAndGender(a, row)) continue;
          if (Math.abs(a.age - row.age) > 1) continue;
          if (await isOneOff(a.memberId)) minted.push(a);
        }
        if (minted.length === 1) match = minted[0];
      }
      if (match) claimed.add(match._id);
      const values = {
        memberId: idless && match && !hasNoMemberId(match.memberId) ? match.memberId : row.memberId,
        name: row.name,
        age: row.age,
        club: row.club,
        gender,
        weightClass: row.weightClass,
        entryTotal: row.entryTotal,
        ...(row.wso?.trim() ? { wso: row.wso.trim() } : {}),
      };
      if (!match && published) {
        counts.notOnStartList += 1;
        continue;
      }
      if (!match) {
        const doc = { ...values, meet, adaptive: false };
        const inserted = { ...doc, _id: await ctx.db.insert('athletes', doc), _creationTime: Date.now() };
        existing.push(inserted);
        claimed.add(inserted._id);
        counts.inserted += 1;
        continue;
      }
      if (hasSession(match)) {
        if (values.wso && (match.wso ?? '').trim() === '') {
          await ctx.db.patch(match._id, { wso: values.wso });
          match.wso = values.wso;
          counts.updated += 1;
        } else {
          counts.sessionSkipped += 1;
        }
        continue;
      }
      const changed = typedKeys(values).some((key) => match[key] !== values[key]);
      if (!changed) {
        counts.unchanged += 1;
        continue;
      }
      await ctx.db.patch(match._id, values);
      Object.assign(match, values);
      counts.updated += 1;
    }
    const startListLoaded = existing.some((a) => a.sessionNumber !== undefined || (a.sessionPlatform ?? '').trim() !== '');
    if (complete && !startListLoaded && accepted.length > 0) {
      const withdrawn = stored.filter((a) => !claimed.has(a._id) && !hasSession(a) && !a.adaptive);
      if (!allowShrink && exceedsShrink(withdrawn.length, stored.length, ENTRY_PRUNE_LIMIT)) {
        throw new Error(
          `refusing to delete ${withdrawn.length} of ${meet}'s ${stored.length} entrants no longer on its entries list ` +
            `(${withdrawn.slice(0, 10).map((a) => a.name).join(', ')}${withdrawn.length > 10 ? ', …' : ''}). ` +
            `If they really withdrew: npx convex run scrapers/entries:run '{"only":["<target label>"],"allowShrink":true}' (add --prod for production)`,
        );
      }
      for (const a of withdrawn) await ctx.db.delete(a._id);
      counts.deleted = withdrawn.length;
    }
    if (counts.inserted + counts.updated + counts.deleted > 0) {
      await recordWrite(ctx, 'athletes', [
        { kind: 'meet', key: meet },
        { kind: 'table', key: 'athletes' },
      ]);
    }
    return counts;
  },
});

export async function bumpScheduleRevision(ctx: MutationCtx, meet: string, options?: BuilderOptions): Promise<number> {
  const row = await ctx.db
    .query('schedule_revisions')
    .withIndex('by_meet', (q) => q.eq('meet', meet))
    .first();
  const revision = (row?.revision ?? 0) + 1;
  const values = { meet, revision, ...(options ? { options } : {}) };
  if (row) await ctx.db.replace(row._id, values);
  else await ctx.db.insert('schedule_revisions', values);
  return revision;
}

export async function writeBuiltSchedule(
  ctx: MutationCtx,
  meet: string,
  published: PublishedSchedule,
  changes: RosterChanges = NO_ROSTER_CHANGES,
  options?: BuilderOptions,
): Promise<{ sessions: number; placed: number; cleared: number; added: number; removed: number; revision: number }> {
  const roster = await readAll(
    ctx.db.query('athletes').withIndex('by_meet', (q) => q.eq('meet', meet)),
    MEET_ROSTER_MAX,
    'athletes of one meet',
  );
  const byId = new Map(roster.map((row) => [String(row._id), row]));
  const taken = new Set<string>();
  const rowsByKey = new Map<string, Doc<'athletes'>[]>();
  for (const row of roster) rowsByKey.set(athleteKey(row), [...(rowsByKey.get(athleteKey(row)) ?? []), row]);
  const addable = new Map(changes.add.map((entrant) => [athleteKey(entrant), entrant]));
  const placed = new Map<string, { sessionNumber: number; platform: string }>();
  const additions: { entrant: Sport80Entrant; sessionNumber: number; platform: string }[] = [];
  const entriesChanged = (name: string) => apiError(409, `the entries changed since this schedule was built (${name} is no longer entered); build it again`);
  for (const placement of published.placements) {
    if (placement.rosterId === undefined) continue;
    const row = byId.get(placement.rosterId);
    if (!row || taken.has(placement.rosterId)) throw entriesChanged(placement.name);
    taken.add(placement.rosterId);
    placed.set(placement.rosterId, { sessionNumber: placement.sessionNumber, platform: placement.platform });
  }
  for (const placement of published.placements) {
    if (placement.rosterId !== undefined) continue;
    const key = athleteKey(placement);
    const row = rowsByKey.get(key)?.find((candidate) => !taken.has(String(candidate._id)));
    const entrant = row ? undefined : addable.get(key);
    if (entrant) {
      addable.delete(key);
      const unscheduled = roster.find((candidate) => !taken.has(String(candidate._id)) && !hasSession(candidate) && sameUnnumberedLifter(candidate, entrant));
      if (unscheduled) {
        taken.add(String(unscheduled._id));
        placed.set(String(unscheduled._id), { sessionNumber: placement.sessionNumber, platform: placement.platform });
      } else {
        additions.push({ entrant, sessionNumber: placement.sessionNumber, platform: placement.platform });
      }
      continue;
    }
    if (!row) throw entriesChanged(placement.name);
    taken.add(String(row._id));
    placed.set(String(row._id), { sessionNumber: placement.sessionNumber, platform: placement.platform });
  }
  const removable = new Set(changes.remove.map((removal) => removal.id));
  let cleared = 0;
  let removed = 0;
  for (const row of roster) {
    const place = placed.get(String(row._id));
    if (place) {
      if (row.sessionNumber !== place.sessionNumber || row.sessionPlatform !== place.platform) await ctx.db.patch(row._id, { sessionNumber: place.sessionNumber, sessionPlatform: place.platform });
    } else if (removable.has(String(row._id))) {
      await ctx.db.delete(row._id);
      removed++;
    } else if (hasSession(row)) {
      await ctx.db.patch(row._id, { sessionNumber: undefined, sessionPlatform: undefined });
      cleared++;
    }
  }
  for (const { entrant, sessionNumber, platform } of additions) {
    const { memberId, name, age, club, gender, weightClass, entryTotal, wso } = entrant;
    await ctx.db.insert('athletes', {
      memberId,
      name,
      age,
      club,
      gender: normalizeGender(gender),
      weightClass,
      entryTotal,
      meet,
      adaptive: false,
      sessionNumber,
      sessionPlatform: platform,
      ...(wso ? { wso } : {}),
    });
  }
  const existing = await readAll(
    ctx.db.query('session_schedule').withIndex('by_meet', (q) => q.eq('meet', meet)),
    MEET_SESSIONS_MAX,
    'sessions of one meet',
  );
  for (const row of existing) await ctx.db.delete(row._id);
  for (const row of published.rows) await ctx.db.insert('session_schedule', { ...row, meet });
  await recordWrite(ctx, 'athletes', [
    { kind: 'meet', key: meet },
    { kind: 'table', key: 'athletes' },
  ]);
  await recordWrite(ctx, 'session_schedule', [{ kind: 'meet', key: meet }]);
  const revision = await bumpScheduleRevision(ctx, meet, options);
  return { sessions: new Set(published.rows.map((r) => r.sessionId)).size, placed: placed.size + additions.length, cleared, added: additions.length, removed, revision };
}

async function sport80RowsOf(ctx: MutationCtx, meet: string) {
  const rows = await readAll(
    ctx.db.query('sport80_entrants').withIndex('by_meet', (q) => q.eq('meet', meet)),
    MEET_ROSTER_MAX,
    'Sport80 entrants of one meet',
  );
  const check = await ctx.db
    .query('sport80_entrant_checks')
    .withIndex('by_meet', (q) => q.eq('meet', meet))
    .first();
  return { rows, check };
}

async function forgetSport80(ctx: MutationCtx, meet: string): Promise<number> {
  const { rows, check } = await sport80RowsOf(ctx, meet);
  for (const row of rows) await ctx.db.delete(row._id);
  if (check) await ctx.db.delete(check._id);
  return rows.length;
}

export const forgetSport80Entrants = internalMutation({
  args: { meet: v.string() },
  handler: async (ctx, { meet }) => ({ deleted: await forgetSport80(ctx, meet) }),
});

export const recordSport80Entrants = internalMutation({
  args: { meet: v.string(), rows: v.array(entryRow) },
  handler: async (ctx, { meet, rows }) => {
    if (rows.some((row) => row.meet !== meet)) throw new Error('every row must belong to `meet`');
    const roster = await readAll(
      ctx.db.query('athletes').withIndex('by_meet', (q) => q.eq('meet', meet)),
      MEET_ROSTER_MAX,
      'athletes of one meet',
    );
    if (!roster.some(hasSession)) return { published: false, inserted: 0, updated: 0, deleted: await forgetSport80(ctx, meet) };
    const { accepted } = acceptedEntries(rows);
    if (accepted.length > MEET_ROSTER_MAX) throw new Error(`refusing ${meet}'s Sport80 list: ${accepted.length} entrants is more than ${MEET_ROSTER_MAX}`);
    const { rows: stored, check } = await sport80RowsOf(ctx, meet);
    const storedByKey = new Map(stored.map((row) => [athleteKey(row), row]));
    const kept = new Set<string>();
    const counts = { published: true, inserted: 0, updated: 0, deleted: 0 };
    for (const row of accepted) {
      const values = {
        meet,
        memberId: row.memberId,
        name: row.name,
        age: row.age,
        club: row.club,
        gender: normalizeGender(row.gender),
        weightClass: row.weightClass,
        entryTotal: row.entryTotal,
        ...(row.wso?.trim() ? { wso: row.wso.trim() } : {}),
      };
      const key = athleteKey(row);
      const existing = storedByKey.get(key);
      storedByKey.delete(key);
      if (existing) kept.add(existing._id);
      if (!existing) {
        await ctx.db.insert('sport80_entrants', values);
        counts.inserted++;
      } else if (typedKeys(values).some((field) => existing[field] !== values[field]) || (existing.wso !== undefined && values.wso === undefined)) {
        await ctx.db.replace(existing._id, values);
        counts.updated++;
      }
    }
    for (const row of stored) {
      if (kept.has(row._id)) continue;
      await ctx.db.delete(row._id);
      counts.deleted++;
    }
    const marker = { meet, checkedAt: Date.now(), count: accepted.length };
    if (check) await ctx.db.patch(check._id, marker);
    else await ctx.db.insert('sport80_entrant_checks', marker);
    return counts;
  },
});
