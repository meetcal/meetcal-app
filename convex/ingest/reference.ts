import { INTL_RANKINGS_MAX, QUALIFYING_TOTALS_MAX, STANDARDS_MAX, readAll } from '../lib/boundedRead';
import { v } from 'convex/values';
import { internalMutation, type QueryCtx } from '../_generated/server';
import { WCH_FEDERATION } from '../lib/wch';
import { classKey, normalizeAgeCategory, normalizeFederation, normalizeGender } from '../lib/normalize';
import { exceedsShrink } from '../lib/shrinkGuard';
import { recordWrite } from './hints';
import { DEFAULT_FEDERATION, federationOfRow } from '../lib/federations';
import { replaceExactSet } from './records';
import { type UpsertOutcome, bySpellingOf, classArg, droppedClasses, onePerKey } from './shared';

const storedGender = (gender: string | undefined) => (gender === undefined ? null : normalizeGender(gender));

const DEFAULT_STANDARDS_FEDERATION = 'USAW';

const standardsFederation = (federation: string | undefined) => normalizeFederation(federation ?? DEFAULT_STANDARDS_FEDERATION);

const storedStandardsFederation = (federation: string | undefined) => {
  const normalized = standardsFederation(federation);
  return normalized === DEFAULT_STANDARDS_FEDERATION ? undefined : normalized;
};

async function storedStandardsOf(ctx: QueryCtx, federation: string) {
  const read = (stored: string | undefined) =>
    readAll(
      ctx.db.query('standards').withIndex('by_federation', (q) => q.eq('federation', stored)),
      STANDARDS_MAX,
      'standards',
    );
  if (federation !== DEFAULT_STANDARDS_FEDERATION) return read(federation);
  return [...(await read(undefined)), ...(await read(DEFAULT_STANDARDS_FEDERATION))];
}

export const upsertStandards = internalMutation({
  args: {
    rows: v.array(
      v.object({
        federation: v.optional(v.string()),
        ageCategory: v.string(),
        gender: v.string(),
        weightClass: v.string(),
        standardA: v.number(),
        standardB: v.optional(v.number()),
      }),
    ),
  },
  handler: async (ctx, { rows }): Promise<UpsertOutcome[]> => {
    const outcomes: UpsertOutcome[] = [];
    for (const row of rows) {
      const federation = standardsFederation(row.federation);
      const doc = {
        federation: storedStandardsFederation(row.federation),
        ageCategory: normalizeAgeCategory(row.ageCategory),
        gender: normalizeGender(row.gender),
        weightClass: row.weightClass,
        standardA: row.standardA,
        standardB: row.standardB,
      };
      const existing = (
        await bySpellingOf(doc.gender, (gender) =>
          readAll(
            ctx.db
              .query('standards')
              .withIndex('by_age_gender', (q) => q.eq('ageCategory', doc.ageCategory).eq('gender', gender)),
            STANDARDS_MAX,
            'standards',
          ),
        )
      ).find((s) => s.weightClass === doc.weightClass && standardsFederation(s.federation) === federation);
      if (!existing) {
        await ctx.db.insert('standards', doc);
        outcomes.push({ wasInsert: true, wasChanged: true });
      } else if (
        existing.standardA !== doc.standardA ||
        existing.standardB !== doc.standardB ||
        existing.gender !== doc.gender ||
        existing.federation !== doc.federation
      ) {
        await ctx.db.patch(existing._id, doc);
        outcomes.push({ wasInsert: false, wasChanged: true });
      } else {
        outcomes.push({ wasInsert: false, wasChanged: false });
      }
    }
    if (outcomes.some((o) => o.wasChanged)) await recordWrite(ctx, 'standards', [{ kind: 'table', key: 'standards' }]);
    return outcomes;
  },
});

export const pruneStandards = internalMutation({
  args: { federation: v.optional(v.string()), keep: v.array(classArg), allowShrink: v.optional(v.boolean()), dryRun: v.optional(v.boolean()) },
  handler: async (ctx, { federation, keep, allowShrink, dryRun }) => {
    const scope = standardsFederation(federation);
    const dropped = droppedClasses(`${scope} standards`, await storedStandardsOf(ctx, scope), keep, allowShrink);
    if (dryRun) return { deleted: dropped.map((r) => `${r.ageCategory} ${r.gender} ${r.weightClass}`) };
    for (const row of dropped) await ctx.db.delete(row._id);
    if (dropped.length) await recordWrite(ctx, 'standards', [{ kind: 'table', key: 'standards' }]);
    return { deleted: dropped.map((r) => `${r.ageCategory} ${r.gender} ${r.weightClass}`) };
  },
});

const qualifyingTotalRow = v.object({
  ageCategory: v.string(),
  gender: v.string(),
  weightClass: v.string(),
  qualifyingTotal: v.number(),
  invitationTotal: v.optional(v.number()),
});

export const replaceQualifyingTotalSet = internalMutation({
  args: { eventName: v.string(), federation: v.optional(v.string()), rows: v.array(qualifyingTotalRow), onlyIfAbsent: v.optional(v.boolean()) },
  handler: async (ctx, { eventName, federation, rows, onlyIfAbsent }) => {
    const storedFederation = federation === undefined || federationOfRow(federation) === DEFAULT_FEDERATION ? undefined : federationOfRow(federation);
    if (!eventName.trim()) throw new Error('eventName is required');
    if (!rows.length) throw new Error(`refusing to replace ${eventName} qualifying totals with an empty payload`);
    const stored = (
      await readAll(
        ctx.db.query('qualifying_totals').withIndex('by_event', (q) => q.eq('eventName', eventName)),
        QUALIFYING_TOTALS_MAX,
        'qualifying totals',
      )
    ).filter((row) => federationOfRow(row.federation) === federationOfRow(storedFederation));
    if (storedFederation === WCH_FEDERATION || storedFederation === 'BWL') {
      const incoming = new Map(rows.map((row) => [classKey(row), row]));
      const existing = new Set(stored.map(classKey));
      const nation = storedFederation === 'BWL' ? 'British' : 'Canadian';
      if (existing.size !== stored.length || stored.some((row) => !incoming.has(classKey(row)))) throw new Error(`refusing to remove ${nation} qualifying totals`);
      if (storedFederation === 'BWL' && stored.some((row) => row.invitationTotal !== undefined && incoming.get(classKey(row))?.invitationTotal === undefined))
        throw new Error('refusing to remove British invitation totals');
      if (onlyIfAbsent && stored.length) {
        if (existing.size !== incoming.size) throw new Error(`incomplete ${nation} qualifying totals already stored`);
        return { inserted: 0, updated: 0, deleted: 0, unchanged: stored.length };
      }
    }
    const counts = await replaceExactSet(ctx, {
      insert: (doc) => ctx.db.insert('qualifying_totals', doc),
      replace: (current, doc) => ctx.db.replace(current._id, doc),
      stored,
      docs: rows.map((row) => ({
        eventName,
        ageCategory: normalizeAgeCategory(row.ageCategory),
        gender: normalizeGender(row.gender),
        weightClass: row.weightClass,
        qualifyingTotal: row.qualifyingTotal,
        ...(row.invitationTotal === undefined ? {} : { invitationTotal: row.invitationTotal }),
        ...(storedFederation === undefined ? {} : { federation: storedFederation }),
      })),
      changed: (current, doc) =>
        current.qualifyingTotal !== doc.qualifyingTotal ||
        current.invitationTotal !== doc.invitationTotal ||
        current.federation !== doc.federation ||
        current.gender !== doc.gender ||
        current.ageCategory !== doc.ageCategory,
      duplicate: (key) => `Duplicate ${eventName} qualifying total in payload: ${key}`,
    });
    if (counts.inserted + counts.updated + counts.deleted > 0) {
      await recordWrite(ctx, 'qualifying_totals', [{ kind: 'table', key: 'qualifying_totals' }]);
    }
    return counts;
  },
});

export const renameQualifyingTotalSet = internalMutation({
  args: { from: v.string(), to: v.string() },
  handler: async (ctx, { from, to }) => {
    if (!to.trim()) throw new Error('to is required');
    if (from === to) throw new Error(`${from} already has that name`);
    const taken = await ctx.db
      .query('qualifying_totals')
      .withIndex('by_event', (q) => q.eq('eventName', to))
      .first();
    if (taken) throw new Error(`refusing to rename ${from} qualifying totals onto existing event ${to}`);
    const rows = await readAll(
      ctx.db
        .query('qualifying_totals')
        .withIndex('by_event', (q) => q.eq('eventName', from)),
      QUALIFYING_TOTALS_MAX,
      'qualifying totals',
    );
    if (!rows.length) throw new Error(`no ${from} qualifying totals to rename`);
    for (const row of rows) await ctx.db.patch(row._id, { eventName: to });
    await recordWrite(ctx, 'qualifying_totals', [{ kind: 'table', key: 'qualifying_totals' }]);
    return { renamed: rows.length };
  },
});

export const deleteQualifyingTotalSet = internalMutation({
  args: { eventName: v.string() },
  handler: async (ctx, { eventName }) => {
    const rows = await readAll(
      ctx.db
        .query('qualifying_totals')
        .withIndex('by_event', (q) => q.eq('eventName', eventName)),
      QUALIFYING_TOTALS_MAX,
      'qualifying totals',
    );
    if (!rows.length) throw new Error(`no ${eventName} qualifying totals to delete`);
    for (const row of rows) await ctx.db.delete(row._id);
    await recordWrite(ctx, 'qualifying_totals', [{ kind: 'table', key: 'qualifying_totals' }]);
    return { deleted: rows.length };
  },
});

const intlRankingRow = v.object({
  ranking: v.number(),
  name: v.string(),
  weightClass: v.optional(v.string()),
  total: v.optional(v.number()),
  percentA: v.optional(v.number()),
});

type SyncCounts = { inserted: number; updated: number; unchanged: number; deleted: number };

export const replaceIntlRankingsGroup = internalMutation({
  args: { meet: v.string(), gender: v.string(), ageCategory: v.string(), rankings: v.array(intlRankingRow) },
  handler: async (ctx, args): Promise<SyncCounts> => {
    const meet = args.meet;
    const gender = normalizeGender(args.gender);
    const ageCategory = normalizeAgeCategory(args.ageCategory);
    for (const [field, value] of [['meet', meet], ['gender', gender], ['ageCategory', ageCategory]] as const) {
      if (!value.trim()) throw new Error(`${field} is required`);
    }
    if (args.rankings.length === 0) {
      throw new Error(`refusing to replace intl rankings for ${meet}/${gender}/${ageCategory} with an empty payload`);
    }
    const existing = (
      await bySpellingOf(gender, (spelling) =>
        readAll(
          ctx.db
            .query('intl_rankings')
            .withIndex('by_gender_age', (q) => q.eq('gender', spelling).eq('ageCategory', ageCategory)),
          INTL_RANKINGS_MAX,
          'international rankings',
        ),
      )
    ).filter((row) => row.meet === meet);
    const keyOf = (ranking: number | undefined, name: string | undefined) => JSON.stringify([ranking, name]);
    const incoming = new Set<string>();
    const writes: { id: (typeof existing)[number]['_id'] | null; doc: Omit<(typeof existing)[number], '_id' | '_creationTime'> }[] = [];
    for (const row of args.rankings) {
      const key = keyOf(row.ranking, row.name);
      if (incoming.has(key)) throw new Error(`Duplicate intl ranking in payload: ${meet}/${gender}/${ageCategory}/${row.ranking}/${row.name}`);
      incoming.add(key);
    }
    const { byKey: existingByKey, deleted: duplicates } = await onePerKey(ctx, existing, (row) => keyOf(row.ranking, row.name));
    const counts: SyncCounts = { inserted: 0, updated: 0, unchanged: 0, deleted: 0 };
    for (const row of args.rankings) {
      const key = keyOf(row.ranking, row.name);
      const doc = { meet, ranking: row.ranking, name: row.name, weightClass: row.weightClass, total: row.total, percentA: row.percentA, gender, ageCategory };
      const current = existingByKey.get(key);
      if (!current) {
        counts.inserted += 1;
        writes.push({ id: null, doc });
      } else if (
        current.legacyId !== undefined ||
        current.gender !== doc.gender ||
        current.weightClass !== doc.weightClass ||
        current.total !== doc.total ||
        current.percentA !== doc.percentA
      ) {
        counts.updated += 1;
        writes.push({ id: current._id, doc });
      } else {
        counts.unchanged += 1;
      }
    }
    const deletions = [...existingByKey.entries()].filter(([key]) => !incoming.has(key)).map(([, row]) => row);
    counts.deleted = deletions.length + duplicates;
    for (const row of deletions) await ctx.db.delete(row._id);
    for (const { id, doc } of writes) {
      if (id) await ctx.db.replace(id, doc);
      else await ctx.db.insert('intl_rankings', doc);
    }
    if (counts.inserted + counts.updated + counts.deleted > 0) {
      await recordWrite(ctx, 'intl_rankings', [{ kind: 'table', key: 'intl_rankings' }]);
    }
    return counts;
  },
});

const INTL_GROUP_PRUNE_LIMIT = { share: 0.25, min: 2 };

export const deleteMissingIntlRankingGroups = internalMutation({
  args: { groups: v.array(v.object({ meet: v.string(), gender: v.string(), ageCategory: v.string() })), allowShrink: v.optional(v.boolean()) },
  handler: async (ctx, { groups, allowShrink }) => {
    const active = new Set(
      groups
        .map((g) => ({ meet: g.meet, gender: normalizeGender(g.gender), ageCategory: normalizeAgeCategory(g.ageCategory) }))
        .filter((g) => g.meet && g.gender && g.ageCategory)
        .map((g) => JSON.stringify([g.meet, g.gender, g.ageCategory])),
    );
    if (active.size === 0) return { deletedGroups: [], deleted: 0 };
    const byGroup = new Map<string, { meet: string; gender: string; ageCategory: string; ids: (typeof rows)[number]['_id'][] }>();
    const rows = await readAll(ctx.db.query('intl_rankings'), INTL_RANKINGS_MAX, 'international rankings');
    for (const row of rows) {
      const key = JSON.stringify([row.meet ?? null, storedGender(row.gender), row.ageCategory ?? null]);
      if (active.has(key)) continue;
      const group = byGroup.get(key) ?? { meet: row.meet ?? '', gender: row.gender ?? '', ageCategory: row.ageCategory ?? '', ids: [] };
      group.ids.push(row._id);
      byGroup.set(key, group);
    }
    const storedGroups = new Set(rows.map((row) => JSON.stringify([row.meet ?? null, storedGender(row.gender), row.ageCategory ?? null]))).size;
    if (!allowShrink && exceedsShrink(byGroup.size, storedGroups, INTL_GROUP_PRUNE_LIMIT)) {
      throw new Error(
        `refusing to prune ${byGroup.size} of ${storedGroups} international rankings groups no longer on the standings page ` +
          `(${[...byGroup.values()].map((g) => `${g.meet}/${g.gender}/${g.ageCategory}`).join(', ')}). ` +
          `If the page really retired them: npx convex run scrapers/intlRankings:run '{"allowShrink":true}' (add --prod for production)`,
      );
    }
    const deletedGroups = [];
    for (const group of byGroup.values()) {
      for (const id of group.ids) await ctx.db.delete(id);
      deletedGroups.push({ meet: group.meet, gender: group.gender, ageCategory: group.ageCategory, deleted: group.ids.length });
    }
    const deleted = deletedGroups.reduce((sum, g) => sum + g.deleted, 0);
    if (deleted > 0) await recordWrite(ctx, 'intl_rankings', [{ kind: 'table', key: 'intl_rankings' }]);
    return { deletedGroups, deleted };
  },
});
