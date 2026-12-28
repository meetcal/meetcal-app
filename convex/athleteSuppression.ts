import { v } from 'convex/values';
import { internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { internalAction, internalMutation, internalQuery, type ActionCtx, type MutationCtx, type QueryCtx } from './_generated/server';
import { bumpKeepingWork, deleteResultRows, queueRelink, recordWrite } from './ingest';
import { MEMBERSHIPS_OF_LIFTER_MAX, NAMES_OF_LIFTER_MAX, readAll, SUPPRESSED_ATHLETES_MAX } from './lib/boundedRead';
import { chunks } from './lib/concurrency';
import { groupBy } from './lib/groupBy';
import { canonicalJson, typedKeys } from './lib/json';
import { candidateLifters, namesOfLifter } from './lib/lifterCandidates';
import { lifterById, membershipsOfLifter } from './lib/lifterHistory';
import { normalizeName } from './lib/names';
import { normalizeGender } from './lib/normalize';
import { athleteOf, entrantReader, isSuppressed, personOfKey, rankingPerson, resultPerson, shownEdits, standingOf, suppressedAthletes, suppressedEntrants, suppressedHolders, suppressionNameKey, type ListedAthlete, type SuppressedAthlete } from './lib/suppression';
import { awaitsItsPerson, withholdResults } from './lib/withheldResults';
import { suppressedAthleteFields } from './schema';

const REMOVAL_BATCH = 50;
const EXAMPLES_SHOWN = 100;
const NAMES_PAGE = 4_000;
const SCHEDULES_A_CALL = 2;
const SWEEP_RETRY_MS = 15 * 60 * 1_000;
const SWEEP_RETRIES = 6;

const suppressedAthlete = v.object(suppressedAthleteFields);

type SweptTable =
  | 'athletes'
  | 'sport80_entrants'
  | 'lifting_results'
  | 'withheld_results'
  | 'records'
  | 'wso_records'
  | 'intl_rankings'
  | 'wch_result_files'
  | 'schedule_revisions'
  | 'schedule_publications'
  | 'schedule_drafts'
  | 'lifters';

type Suppressed = readonly SuppressedAthlete[];

type Sweep<Table extends SweptTable> = {
  pageSize: number;
  find: (ctx: QueryCtx, suppressed: Suppressed, rows: Doc<Table>[]) => Promise<Doc<Table>[]>;
  describe: (row: Doc<Table>, suppressed: Suppressed) => string;
  remove: (ctx: MutationCtx, suppressed: Suppressed, rows: Doc<Table>[]) => Promise<void>;
};

const described = (...parts: (string | number | undefined)[]) => parts.filter((part) => part !== undefined && part !== '').join(' · ');

async function findEntrants<Row extends { meet: string; name: string; memberId: string; gender: string; age: number }>(ctx: QueryCtx, suppressed: Suppressed, rows: Row[]): Promise<Row[]> {
  const found: Row[] = [];
  for (const [meet, entered] of groupBy(rows, (row) => row.meet)) found.push(...(await suppressedEntrants(ctx, suppressed, meet, entered)));
  return found;
}

const describeEntrant = (row: { name: string; meet: string; age: number; club: string }) => described(row.name, row.meet, `age ${row.age}`, row.club);

type HolderRow = Doc<'records'> | Doc<'wso_records'>;

async function clearHolders(ctx: MutationCtx, table: 'records' | 'wso_records', suppressed: Suppressed, rows: readonly HolderRow[]): Promise<void> {
  for (const row of rows) {
    const cleared: Partial<Pick<HolderRow, 'snatchBy' | 'cjBy' | 'totalBy'>> = {};
    for (const field of suppressedHolders(suppressed, row)) cleared[field] = undefined;
    await ctx.db.patch(row._id, cleared);
  }
  await recordWrite(ctx, table, [{ kind: 'table', key: table }]);
}

function holderSweep<Row extends HolderRow>(table: 'records' | 'wso_records', regionOf: (row: Row) => string) {
  return {
    pageSize: 2_000,
    find: async (_ctx: QueryCtx, suppressed: Suppressed, rows: Row[]) => rows.filter((row) => suppressedHolders(suppressed, row).length > 0),
    describe: (row: Row, suppressed: Suppressed) =>
      described(regionOf(row), row.ageCategory, row.gender, row.weightClass, suppressedHolders(suppressed, row).map((field) => row[field]?.name).join(', ')),
    remove: (ctx: MutationCtx, suppressed: Suppressed, rows: Row[]) => clearHolders(ctx, table, suppressed, rows),
  };
}

const fileRefsKept = (suppressed: Suppressed, { results, date }: Doc<'wch_result_files'>) =>
  results.filter((result) => !isSuppressed(suppressed, { name: result.name, division: result.age, date: date ?? undefined }));

const heldEdits = (row: Doc<'schedule_revisions'> | Doc<'schedule_publications'> | Doc<'schedule_drafts'>) => ('edits' in row && row.edits ? row.edits : []);

const namesKept = (suppressed: Suppressed, names: readonly string[] | undefined) => names?.filter((name) => !isSuppressed(suppressed, { name }));

const namesHeld = (row: Doc<'schedule_publications'>) => [...(row.added ?? []), ...(row.removed ?? [])];

const editsKept = (ctx: QueryCtx, suppressed: Suppressed, row: Parameters<typeof heldEdits>[0], entrantsOf: ReturnType<typeof entrantReader>) =>
  shownEdits(ctx, suppressed, row.meet, heldEdits(row), entrantsOf);

async function holdingSuppressedEdits<Row extends Parameters<typeof heldEdits>[0]>(ctx: QueryCtx, suppressed: Suppressed, rows: readonly Row[]): Promise<Set<Row>> {
  const holding = new Set<Row>();
  const entrantsOf = entrantReader(ctx);
  for (const row of rows) if ((await editsKept(ctx, suppressed, row, entrantsOf)).length < heldEdits(row).length) holding.add(row);
  return holding;
}

const describeEdits = (row: Parameters<typeof heldEdits>[0], suppressed: Suppressed) => {
  const names = heldEdits(row).flatMap((edit) => ('athlete' in edit && isSuppressed(suppressed, personOfKey(edit.athlete)) ? [personOfKey(edit.athlete).name] : []));
  return described(row.meet, [...new Set(names)].join(', '));
};

const editSweep = {
  pageSize: SCHEDULES_A_CALL,
  find: async <Row extends Doc<'schedule_revisions'> | Doc<'schedule_drafts'>>(ctx: QueryCtx, suppressed: Suppressed, rows: Row[]) => [...(await holdingSuppressedEdits(ctx, suppressed, rows))],
  describe: describeEdits,
  remove: async (ctx: MutationCtx, suppressed: Suppressed, rows: (Doc<'schedule_revisions'> | Doc<'schedule_drafts'>)[]) => {
    const entrantsOf = entrantReader(ctx);
    for (const row of rows) await ctx.db.patch(row._id, { edits: await editsKept(ctx, suppressed, row, entrantsOf) });
  },
};

const sourceFieldsOf = ({ _id, _creationTime, lifterId, lifterMatch, soleLifterId, identityConflict, handMatched, nameShared, nameKey, legacyId, ...fields }: Doc<'lifting_results'>) => fields;

const SWEEPS: { [Table in SweptTable]: Sweep<Table> } = {
  sport80_entrants: {
    pageSize: 2_000,
    find: findEntrants,
    describe: describeEntrant,
    remove: async (ctx, _suppressed, rows) => {
      for (const row of rows) await ctx.db.delete(row._id);
    },
  },
  athletes: {
    pageSize: 2_000,
    find: findEntrants,
    describe: describeEntrant,
    remove: async (ctx, _suppressed, rows) => {
      for (const row of rows) await ctx.db.delete(row._id);
      const meets = new Set(rows.map((row) => row.meet));
      for (const meet of meets) await bumpKeepingWork(ctx, meet);
      await recordWrite(ctx, 'athletes', [...[...meets].map((meet) => ({ kind: 'meet', key: meet })), { kind: 'table', key: 'athletes' }]);
    },
  },
  lifting_results: {
    pageSize: 2_000,
    find: async (_ctx, suppressed, rows) => rows.filter((row) => isSuppressed(suppressed, resultPerson(row))),
    describe: (row, suppressed) => described(row.name, row.meet, row.date, row.age, row.federation, awaitsItsPerson(suppressed, row) ? 'withheld until Sport80 says whose it is' : undefined),
    remove: async (ctx, suppressed, rows) => {
      const names = await withholdResults(ctx, rows.filter((row) => awaitsItsPerson(suppressed, row)).map(sourceFieldsOf));
      await deleteResultRows(ctx, rows);
      for (const nameKey of names) await queueRelink(ctx, nameKey);
    },
  },
  withheld_results: {
    pageSize: 2_000,
    find: async (_ctx, suppressed, rows) => rows.filter(({ row }) => row !== undefined && standingOf(suppressed, resultPerson(row)) === 'suppressed'),
    describe: ({ row }) => described(row?.name, row?.meet, row?.date, row?.age, row?.federation),
    remove: async (ctx, _suppressed, rows) => {
      for (const row of rows) await ctx.db.delete(row._id);
    },
  },
  records: holderSweep('records', (row: Doc<'records'>) => row.recordType),
  wso_records: holderSweep('wso_records', (row: Doc<'wso_records'>) => row.wso),
  intl_rankings: {
    pageSize: 2_000,
    find: async (_ctx, suppressed, rows) => rows.filter((row) => row.name !== undefined && isSuppressed(suppressed, rankingPerson(row.name, row))),
    describe: (row) => described(row.name, row.meet, row.gender, row.ageCategory, row.weightClass),
    remove: async (ctx, _suppressed, rows) => {
      for (const row of rows) await ctx.db.delete(row._id);
      await recordWrite(ctx, 'intl_rankings', [{ kind: 'table', key: 'intl_rankings' }]);
    },
  },
  wch_result_files: {
    pageSize: 100,
    find: async (_ctx, suppressed, rows) => rows.filter((row) => fileRefsKept(suppressed, row).length < row.results.length),
    describe: (row) => described(row.meet ?? row.url, row.date ?? undefined),
    remove: async (ctx, suppressed, rows) => {
      for (const row of rows) await ctx.db.patch(row._id, { results: fileRefsKept(suppressed, row) });
    },
  },
  schedule_revisions: editSweep,
  schedule_publications: {
    pageSize: SCHEDULES_A_CALL,
    find: async (ctx, suppressed, rows) => {
      const holding = await holdingSuppressedEdits(ctx, suppressed, rows);
      return rows.filter((row) => holding.has(row) || namesHeld(row).some((name) => isSuppressed(suppressed, { name })));
    },
    describe: describeEdits,
    remove: async (ctx, suppressed, rows) => {
      const entrantsOf = entrantReader(ctx);
      for (const row of rows) {
        await ctx.db.patch(row._id, { edits: await editsKept(ctx, suppressed, row, entrantsOf), added: namesKept(suppressed, row.added), removed: namesKept(suppressed, row.removed) });
      }
    },
  },
  schedule_drafts: editSweep,
  lifters: {
    pageSize: 2_000,
    find: async (_ctx, suppressed, rows) => rows.filter((row) => isSuppressed(suppressed, row)),
    describe: (row) => described(row.name, row.athleteId, row.birthYear, row.club),
    remove: async (ctx, _suppressed, rows) => {
      for (const { _id, athleteId } of rows) await forgetSport80Identity(ctx, _id, athleteId);
    },
  },
};

async function forgetSport80Identity(ctx: MutationCtx, id: Id<'lifters'>, athleteId: string): Promise<void> {
  const memberships = ctx.db.query('lifter_memberships').withIndex('by_athleteId', (q) => q.eq('athleteId', athleteId));
  const names = await readAll(ctx.db.query('lifter_names').withIndex('by_athleteId', (q) => q.eq('athleteId', athleteId)), NAMES_OF_LIFTER_MAX, 'names of one athlete');
  for (const row of await readAll(memberships, MEMBERSHIPS_OF_LIFTER_MAX, 'memberships of one athlete')) await ctx.db.delete(row._id);
  for (const row of names) await ctx.db.delete(row._id);
  await ctx.db.delete(id);
  for (const { nameKey } of names) if ((await candidateLifters(ctx, nameKey)).length > 0) await queueRelink(ctx, nameKey);
}

const sweptTable = v.union(...typedKeys(SWEEPS).map((table) => v.literal(table)));

type FoundPage = { ids: string[]; examples: string[]; cursor: string; isDone: boolean };

async function findOnPage<Table extends SweptTable>(ctx: QueryCtx, table: Table, suppressed: Suppressed, cursor: string | null): Promise<FoundPage> {
  const sweep: Sweep<Table> = SWEEPS[table];
  const { page, continueCursor, isDone } = await ctx.db.query(table).paginate({ cursor, numItems: sweep.pageSize });
  const found = await sweep.find(ctx, suppressed, page);
  return { ids: found.map((row) => row._id), examples: found.map((row) => sweep.describe(row, suppressed)), cursor: continueCursor, isDone };
}

async function removeFound<Table extends SweptTable>(ctx: MutationCtx, table: Table, suppressed: Suppressed, ids: readonly string[]): Promise<number> {
  const sweep: Sweep<Table> = SWEEPS[table];
  const rows: Doc<Table>[] = [];
  for (const id of ids) {
    const rowId = ctx.db.normalizeId(table, id);
    const row = rowId && (await ctx.db.get(rowId));
    if (row) rows.push(row);
  }
  const found = await sweep.find(ctx, suppressed, rows);
  if (found.length > 0) await sweep.remove(ctx, suppressed, found);
  return found.length;
}

export const foundPage = internalQuery({
  args: { table: sweptTable, suppressed: v.array(suppressedAthlete), cursor: v.union(v.string(), v.null()) },
  handler: (ctx, { table, suppressed, cursor }): Promise<FoundPage> => findOnPage(ctx, table, suppressed, cursor),
});

export const removeRows = internalMutation({
  args: { table: sweptTable, suppressed: v.array(suppressedAthlete), ids: v.array(v.string()) },
  handler: (ctx, { table, suppressed, ids }): Promise<number> => removeFound(ctx, table, suppressed, ids),
});

type NamedAthlete = Pick<Doc<'lifters'>, 'athleteId' | 'name' | 'gender' | 'birthYear' | 'club' | 'wso'>;

const requestedAthlete = {
  names: v.array(v.string()),
  athleteIds: v.optional(v.array(v.string())),
  memberIds: v.optional(v.array(v.string())),
  gender: v.optional(v.string()),
  birthYear: v.optional(v.number()),
};

type DescribedAthlete = { athlete: SuppressedAthlete; storedNames: string[] };

export const describeAthlete = internalQuery({
  args: requestedAthlete,
  handler: async (ctx, { names, athleteIds, memberIds = [], gender, birthYear }): Promise<DescribedAthlete> => {
    if (names.length === 0 || names.some((name) => suppressionNameKey(name) === '')) throw new Error("give every spelling of the athlete's name in names");
    const known = [];
    for (const athleteId of athleteIds ?? []) {
      const athlete = await lifterById(ctx, athleteId);
      if (!athlete) throw new Error(`no athlete is stored with the Sport80 id ${athleteId}`);
      known.push(athlete);
    }
    const storedNames = new Set([...names, ...known.map((athlete) => athlete.name)].map(normalizeName));
    const numbers = new Set(memberIds);
    for (const { athleteId } of known) {
      for (const nameKey of await namesOfLifter(ctx, athleteId)) storedNames.add(nameKey);
      for (const membership of await membershipsOfLifter(ctx, athleteId)) numbers.add(membership);
    }
    const knownGender = gender ?? known.find((athlete) => athlete.gender !== undefined)?.gender;
    return {
      storedNames: [...storedNames],
      athlete: {
        nameKeys: [...new Set([...storedNames].map(suppressionNameKey))],
        memberIds: [...numbers],
        athleteIds: athleteIds ?? [],
        otherAthleteIds: [],
        gender: knownGender && normalizeGender(knownGender),
        birthYear: birthYear ?? known.find((athlete) => athlete.birthYear !== undefined)?.birthYear,
      },
    };
  },
});

type SpellingsPage = { spellings: string[]; cursor: string; isDone: boolean };

export const spellingsPage = internalQuery({
  args: { nameKeys: v.array(v.string()), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { nameKeys, cursor }): Promise<SpellingsPage> => {
    const { page, continueCursor, isDone } = await ctx.db.query('lifter_names').paginate({ cursor, numItems: NAMES_PAGE });
    return { spellings: page.map((row) => row.nameKey).filter((nameKey) => nameKeys.includes(suppressionNameKey(nameKey))), cursor: continueCursor, isDone };
  },
});

export const namesakesOf = internalQuery({
  args: { storedNames: v.array(v.string()), athleteIds: v.array(v.string()) },
  handler: async (ctx, { storedNames, athleteIds }): Promise<NamedAthlete[]> => {
    const namesakes = new Map<string, NamedAthlete>();
    for (const nameKey of storedNames) {
      for (const { athleteId, name, gender, birthYear, club, wso } of await candidateLifters(ctx, nameKey)) {
        if (!athleteIds.includes(athleteId)) namesakes.set(athleteId, { athleteId, name, gender, birthYear, club, wso });
      }
    }
    return [...namesakes.values()];
  },
});

async function findNamesakes(ctx: ActionCtx, { nameKeys, athleteIds }: Pick<SuppressedAthlete, 'nameKeys' | 'athleteIds'>, names: readonly string[]): Promise<NamedAthlete[]> {
  const storedNames = new Set(names);
  let cursor: string | null = null;
  for (let isDone = false; !isDone;) {
    const page: SpellingsPage = await ctx.runQuery(internal.athleteSuppression.spellingsPage, { nameKeys, cursor });
    for (const spelling of page.spellings) storedNames.add(spelling);
    cursor = page.cursor;
    isDone = page.isDone;
  }
  return await ctx.runQuery(internal.athleteSuppression.namesakesOf, { storedNames: [...storedNames], athleteIds });
}

export const add = internalMutation({
  args: { athlete: suppressedAthlete },
  handler: async (ctx, { athlete }): Promise<Id<'suppressed_athletes'>> => {
    const listed = await suppressedAthletes(ctx);
    const same = listed.find((entry) => canonicalJson(athleteOf(entry)) === canonicalJson(athlete));
    if (same) {
      await ctx.db.patch(same._id, { sweepDue: true });
      return same._id;
    }
    if (listed.length >= SUPPRESSED_ATHLETES_MAX) throw new Error(`the suppression list holds its most, ${SUPPRESSED_ATHLETES_MAX} athletes; raise SUPPRESSED_ATHLETES_MAX (convex/lib/boundedRead.ts) before adding another`);
    return await ctx.db.insert('suppressed_athletes', { ...athlete, sweepDue: true });
  },
});

export const extend = internalMutation({
  args: { id: v.id('suppressed_athletes'), otherAthleteIds: v.array(v.string()) },
  handler: async (ctx, { id, otherAthleteIds }): Promise<SuppressedAthlete | null> => {
    const listed = await ctx.db.get(id);
    if (!listed) return null;
    const extended = { ...athleteOf(listed), otherAthleteIds: [...new Set([...listed.otherAthleteIds, ...otherAthleteIds])] };
    await ctx.db.patch(id, { ...extended, unsureAthleteIds: listed.unsureAthleteIds?.filter((athleteId) => !otherAthleteIds.includes(athleteId)) });
    return extended;
  },
});

export const settle = internalMutation({
  args: { id: v.id('suppressed_athletes'), swept: suppressedAthlete },
  handler: async (ctx, { id, swept }): Promise<boolean> => {
    const listed = await ctx.db.get(id);
    if (!listed || canonicalJson(athleteOf(listed)) !== canonicalJson(swept)) return false;
    await ctx.db.patch(id, { sweepDue: undefined });
    return true;
  },
});

export const list = internalQuery({
  args: {},
  handler: async (ctx): Promise<Doc<'suppressed_athletes'>[]> => await suppressedAthletes(ctx),
});

export const allowAgain = internalMutation({
  args: { id: v.id('suppressed_athletes') },
  handler: async (ctx, { id }): Promise<{ allowed: Id<'suppressed_athletes'> }> => {
    if (!(await ctx.db.get(id))) throw new Error(`${id} is not on the suppression list`);
    await ctx.db.delete(id);
    return { allowed: id };
  },
});

type SweepAnswer = { dryRun: boolean; rows: Partial<Record<SweptTable, number>>; examples: string[] };

async function sweepTables(ctx: ActionCtx, suppressed: SuppressedAthlete[], dryRun: boolean): Promise<SweepAnswer> {
  const rows: Partial<Record<SweptTable, number>> = {};
  const examples: string[] = [];
  for (const table of typedKeys(SWEEPS)) {
    let count = 0;
    let cursor: string | null = null;
    for (let isDone = false; !isDone;) {
      const page: FoundPage = await ctx.runQuery(internal.athleteSuppression.foundPage, { table, suppressed, cursor });
      examples.push(...page.examples.map((example) => `${table}: ${example}`));
      if (dryRun) count += page.ids.length;
      else for (const ids of chunks(page.ids, REMOVAL_BATCH)) count += await ctx.runMutation(internal.athleteSuppression.removeRows, { table, suppressed, ids });
      cursor = page.cursor;
      isDone = page.isDone;
    }
    if (count > 0) rows[table] = count;
  }
  return { dryRun, rows, examples: examples.slice(0, EXAMPLES_SHOWN) };
}

type Removal = SweepAnswer & { athlete: SuppressedAthlete; namesakes: NamedAthlete[]; suppressionId?: string };

export const removeAthlete = internalAction({
  args: { ...requestedAthlete, dryRun: v.optional(v.boolean()) },
  handler: async (ctx, { dryRun = true, ...requested }): Promise<Removal> => {
    const { athlete: described, storedNames }: DescribedAthlete = await ctx.runQuery(internal.athleteSuppression.describeAthlete, requested);
    const namesakes = await findNamesakes(ctx, described, storedNames);
    if (!dryRun && namesakes.length > 0 && requested.athleteIds === undefined) {
      throw new Error(`Sport80 lists ${namesakes.length} athlete(s) with this name: ${JSON.stringify(namesakes)}. Pass the athlete's own ids in athleteIds, or [] when none of them is the athlete`);
    }
    const athlete = { ...described, otherAthleteIds: namesakes.map(({ athleteId }) => athleteId) };
    if (dryRun) return { ...(await sweepTables(ctx, [athlete], dryRun)), athlete, namesakes };
    const suppressionId: Id<'suppressed_athletes'> = await ctx.runMutation(internal.athleteSuppression.add, { athlete });
    await ctx.scheduler.runAfter(SWEEP_RETRY_MS, internal.athleteSuppression.finishRemoval, { id: suppressionId });
    const answer = await sweepTables(ctx, [athlete], dryRun);
    await ctx.runMutation(internal.athleteSuppression.settle, { id: suppressionId, swept: athlete });
    return { ...answer, athlete, namesakes, suppressionId };
  },
});

export const finishRemoval = internalAction({
  args: { id: v.id('suppressed_athletes'), attempt: v.optional(v.number()) },
  handler: async (ctx, { id, attempt = 0 }): Promise<SweepAnswer | null> => {
    const listed: ListedAthlete[] = await ctx.runQuery(internal.athleteSuppression.list, {});
    const entry = listed.find(({ _id }) => _id === id);
    if (!entry?.sweepDue) return null;
    if (attempt < SWEEP_RETRIES) await ctx.scheduler.runAfter(SWEEP_RETRY_MS * 2 ** attempt, internal.athleteSuppression.finishRemoval, { id, attempt: attempt + 1 });
    const namesakes = await findNamesakes(ctx, entry, entry.nameKeys);
    const athlete: SuppressedAthlete | null = await ctx.runMutation(internal.athleteSuppression.extend, { id, otherAthleteIds: namesakes.map(({ athleteId }) => athleteId) });
    if (!athlete) return null;
    const answer = await sweepTables(ctx, [athlete], false);
    await ctx.runMutation(internal.athleteSuppression.settle, { id, swept: athlete });
    return answer;
  },
});

export const sweep = internalAction({
  args: { dryRun: v.optional(v.boolean()) },
  handler: async (ctx, { dryRun = true }): Promise<SweepAnswer> => {
    const listed: Doc<'suppressed_athletes'>[] = await ctx.runQuery(internal.athleteSuppression.list, {});
    return await sweepTables(ctx, listed.map(athleteOf), dryRun);
  },
});
