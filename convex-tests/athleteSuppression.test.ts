import { getFunctionName } from 'convex/server';
import * as suppression from '../convex/athleteSuppression';
import { linkLifterResults, markSoleLifterRows, MAX_LINK_NAMES, pruneEventResults, recordSport80Entrants, replaceIntlRankingsGroup, replaceMeetAthletes, replaceRecordSet, replaceWsoRecordSet, settleWchResultFile, upsertEntryAthletes, upsertLifters, upsertLiftingResults, upsertRecords } from '../convex/ingest';
import { SUPPRESSED_ATHLETES_MAX } from '../convex/lib/boundedRead';
import { writeHistories } from '../convex/lib/history';
import { isSuppressed, type SuppressedAthlete } from '../convex/lib/suppression';
import { WITHHELD_FOR_MS } from '../convex/lib/withheldResults';
import { liftersByName } from '../convex/lifters';
import schema from '../convex/schema';
import { match } from '../convex/unresolvedResults';
import type { MutationCtx } from '../convex/_generated/server';
import { fakeMutationCtx, handlerOf } from './support/fakeDb';

type Row = Record<string, unknown>;

const MEET = 'Rose City Open';

const JANE: SuppressedAthlete = { nameKeys: ['jane doe'], memberIds: ['1001'], athleteIds: ['501'], otherAthleteIds: ['777'], gender: 'Women', birthYear: 2014 };
const listed: Row[] = [JANE];

const meetRow: Row = { name: MEET, status: 'upcoming', startDate: '2026-12-30', endDate: '2026-12-31', timeZone: 'America/New_York', venueName: 'Hall', venueCity: 'Raleigh' };
const entrant = (name: string, extra: Row = {}): Row => ({ meet: MEET, memberId: '1001', name, age: 12, club: 'Oak', gender: 'Women', weightClass: '48', entryTotal: 90, ...extra });
const athlete = (name: string, extra: Row = {}): Row => ({ ...entrant(name, extra), adaptive: false });
const result = (name: string, extra: Row = {}): Row => ({ eventId: 'e1', meet: MEET, date: '2026-03-01', name, age: "Women's 13 Under Age Group 48kg", snatchBest: 40, cjBest: 50, total: 90, adaptive: false, federation: 'USAW', ...extra });
const storedResult = (name: string, extra: Row = {}): Row => ({ ...result(name, extra), nameKey: name.toLowerCase() });
const record = (extra: Row = {}): Row => ({ recordType: 'USAW', ageCategory: 'U13', gender: 'Women', weightClass: '48', snatchRecord: 40, cjRecord: 50, totalRecord: 90, snatchBy: { name: 'Jane Doe', date: '2026-03-01' }, cjBy: { name: 'Ann Poe' }, ...extra });
const names = (rows: Row[]) => rows.map((row) => row.name);

const run = <Result = unknown>(registered: unknown, ctx: unknown, args: unknown) => handlerOf<unknown, Result>(registered)(ctx, args);

const commands = new Map<string, unknown>(Object.entries(suppression));

function actionCtx(ctx: unknown) {
  const call = (reference: never, args: unknown) => {
    return run(commands.get(getFunctionName(reference).split(':')[1] ?? ''), ctx, args);
  };
  return { runQuery: call, runMutation: call, scheduler: (ctx as { scheduler: unknown }).scheduler };
}

beforeEach(() => jest.spyOn(console, 'warn').mockImplementation(() => {}));
afterEach(() => jest.restoreAllMocks());

describe('who a suppression covers', () => {
  const suppressed = (person: Parameters<typeof isSuppressed>[1]) => isSuppressed([JANE], person);

  it('covers every spelling of the name with nothing else known', () => {
    expect(suppressed({ name: ' JANE  Dóe ' })).toBe(true);
    expect(suppressed({ name: 'Jane-Doe' })).toBe(true);
    expect(suppressed({ name: 'Janet Doe' })).toBe(false);
  });

  it('covers the Sport80 identity and the member number under another first name', () => {
    expect(suppressed({ name: 'J. Smith', athleteId: '501' })).toBe(true);
    expect(suppressed({ name: 'Janie Doe', memberId: '1001' })).toBe(false);
    expect(isSuppressed([{ ...JANE, memberIds: ['100100'] }], { name: 'Janie Doe', memberId: '100100' })).toBe(true);
  });

  it('leaves a namesake alone when the facts say it is another person', () => {
    expect(suppressed({ name: 'Jane Doe', athleteId: '777' })).toBe(false);
    expect(suppressed({ name: 'Jane Doe', gender: 'M' })).toBe(false);
    expect(suppressed({ name: 'Jane Doe', birthYear: 1980 })).toBe(false);
    expect(suppressed({ name: 'Jane Doe', birthYear: 2015 })).toBe(true);
    expect(suppressed({ name: 'Jane Doe', division: "Women's Masters (40-44) 71kg", date: '2026-03-01' })).toBe(false);
  });
});

describe('imports', () => {
  const world = (extra: Record<string, Row[]> = {}) => fakeMutationCtx({ suppressed_athletes: listed, meets: [meetRow], ...extra });

  it('keep a suppressed athlete out of a start list, whoever uploads it', async () => {
    const { ctx, rows } = world();
    const counts = await run(replaceMeetAthletes, ctx, { meet: MEET, rows: [athlete('Jane Doe'), athlete('Ann Poe', { memberId: '2' })], allowUnchecked: true });
    expect(names(rows('athletes'))).toEqual(['Ann Poe']);
    expect(counts).toEqual({ deleted: 0, inserted: 1 });
  });

  it('keep a namesake of another age on the start list', async () => {
    const { ctx, rows } = world();
    await run(replaceMeetAthletes, ctx, { meet: MEET, rows: [athlete('Jane Doe', { memberId: '9', age: 40 })], allowUnchecked: true });
    expect(names(rows('athletes'))).toEqual(['Jane Doe']);
  });

  it('keep a suppressed athlete out of the Sport80 entries', async () => {
    const { ctx, rows } = world();
    await run(upsertEntryAthletes, ctx, { meet: MEET, rows: [entrant('Jane Doe'), entrant('Ann Poe', { memberId: '2' })], complete: true });
    expect(names(rows('athletes'))).toEqual(['Ann Poe']);
    const published = world({ athletes: [athlete('Ann Poe', { memberId: '2', sessionNumber: 1, sessionPlatform: 'Red' })] });
    await run(recordSport80Entrants, published.ctx, { meet: MEET, rows: [entrant('Jane Doe'), entrant('Ann Poe', { memberId: '2' })] });
    expect(names(published.rows('sport80_entrants'))).toEqual(['Ann Poe']);
  });

  it('keep a suppressed athlete out of the results of every federation', async () => {
    const { ctx, rows } = world();
    const incoming = [result('Jane Doe'), result('Jane Doe', { federation: 'IWF', eventId: 'e2' }), result('Ann Poe')];
    expect(await run(upsertLiftingResults, ctx, { rows: incoming })).toMatchObject({ inserted: 1, unchanged: 0 });
    expect(names(rows('lifting_results'))).toEqual(['Ann Poe']);
    expect(rows('athlete_history').map((row) => row.nameKey)).toEqual(['ann poe']);
  });

  it('keep a suppressed athlete out of Canadian results and their file ledger', async () => {
    const { ctx, rows } = world();
    const identity = { eventId: 'wch-20260301-rose-city-open', meet: MEET, date: '2026-03-01' };
    const canadian = (name: string) => result(name, { ...identity, federation: 'WCH', age: 'Youth Women', bodyWeight: 47 });
    const file = { url: 'https://example.ca/r.pdf', source: 'wch', status: 'stored', contentHash: 'h', results: [{ name: 'Jane Doe', age: 'Youth Women' }, { name: 'Ann Poe', age: 'Youth Women' }], ...identity };
    await run(settleWchResultFile, ctx, { file, rows: [canadian('Jane Doe'), canadian('Ann Poe')] });
    expect(names(rows('lifting_results'))).toEqual(['Ann Poe']);
    expect(rows('wch_result_files')).toMatchObject([{ results: [{ name: 'Ann Poe' }] }]);
  });

  it('store a record without the name of a suppressed holder', async () => {
    const { ctx, rows } = world();
    await run(replaceRecordSet, ctx, { recordType: 'USAW', rows: [record()] });
    expect(rows('records')).toMatchObject([{ snatchRecord: 40, cjBy: { name: 'Ann Poe' } }]);
    expect(rows('records')[0]).not.toHaveProperty('snatchBy');
    await run(upsertRecords, ctx, { rows: [record()] });
    expect(rows('records')[0]).not.toHaveProperty('snatchBy');
    const { recordType: _recordType, ...regional } = record();
    await run(replaceWsoRecordSet, ctx, { wso: 'Carolina', rows: [{ ...regional, wso: 'Carolina' }] });
    expect(rows('wso_records')[0]).not.toHaveProperty('snatchBy');
  });

  it('keep the other records of a set when a suppressed athlete takes one from its named holder', async () => {
    const { ctx, rows } = world();
    const { recordType: _recordType, ...regional } = record();
    const held = { ...regional, snatchBy: { name: 'Ann Poe' } };
    for (const taken of [held, { ...regional, snatchRecord: 41 }]) {
      await run(upsertRecords, ctx, { rows: [{ ...taken, recordType: 'BWL' }] });
      await run(replaceWsoRecordSet, ctx, { wso: 'Ontario', rows: [{ ...taken, wso: 'Ontario' }] });
    }
    for (const table of ['records', 'wso_records'] as const) {
      expect(rows(table)).toMatchObject([{ snatchRecord: 41, cjBy: { name: 'Ann Poe' } }]);
      expect(rows(table)[0]?.snatchBy).toBeUndefined();
    }
  });

  it('keep a suppressed athlete out of the international rankings and the Sport80 identities', async () => {
    const { ctx, rows } = world();
    await run(replaceIntlRankingsGroup, ctx, { meet: 'Worlds', gender: 'Women', ageCategory: 'U15', rankings: [{ ranking: 1, name: 'Jane Doe' }, { ranking: 2, name: 'Ann Poe' }] });
    expect(names(rows('intl_rankings'))).toEqual(['Ann Poe']);
    const sighting = { athleteId: '501', membership: '3003', name: 'Jane Doe', gender: 'Women', birthYear: 2014, club: null, wso: null, date: '2026-03-01' };
    await run(upsertLifters, ctx, { sightings: [sighting] });
    expect([...rows('lifters'), ...rows('lifter_names'), ...rows('lifter_memberships')]).toEqual([]);
  });
});

const edits = [
  { kind: 'addAthlete', athlete: '1001|jane doe', toSession: 1, toPlatform: 'Red' },
  { kind: 'swapSessions', session: 1, withSession: 2 },
];

async function storedWorld() {
  const world = fakeMutationCtx({
    meets: [meetRow],
    athletes: [athlete('Jane Doe'), athlete('Jane Doe', { memberId: '9', age: 40 }), athlete('Ann Poe', { memberId: '2' })],
    sport80_entrants: [entrant('Jane Doe'), entrant('Ann Poe', { memberId: '2' })],
    lifting_results: [storedResult('Jane Doe', { lifterId: '501' }), storedResult('Jane Doe', { eventId: 'e9', lifterId: '777' }), storedResult('Ann Poe')],
    records: [record()],
    wso_records: [{ ...record({ recordType: undefined }), wso: 'Carolina' }],
    intl_rankings: [{ meet: 'Worlds', ranking: 1, name: 'Jane Doe', gender: 'Women', ageCategory: 'U15' }],
    wch_result_files: [{ url: 'u', meet: 'M', date: '2026-01-01', results: [{ name: 'Jane Doe', age: 'Youth Women' }, { name: 'Ann Poe', age: 'Youth Women' }] }],
    schedule_revisions: [{ meet: 'Other Meet', revision: 3, edits }],
    schedule_publications: [{ meet: MEET, userId: 'u', edits, added: ['Jane Doe', 'Ann Poe'] }],
    schedule_drafts: [{ meet: MEET, userId: 'u', edits }, { meet: MEET, userId: 'v', deletedAt: 1 }],
    lifters: [
      { athleteId: '501', name: 'Jane Doe', nameKey: 'jane doe', gender: 'Women', birthYear: 2014, seenAt: '2026-03-01' },
      { athleteId: '777', name: 'Jane Doe', nameKey: 'jane doe', gender: 'Women', birthYear: 2014, seenAt: '2026-03-01' },
    ],
    lifter_names: [{ nameKey: 'jane doe', athleteId: '501' }, { nameKey: 'jane doe', athleteId: '777' }],
    lifter_memberships: [{ membership: '1001', athleteId: '501' }, { membership: '9', athleteId: '777' }],
  });
  await writeHistories(world.ctx as unknown as MutationCtx, ['jane doe', 'ann poe']);
  return world;
}

const REMOVED = { athletes: 1, sport80_entrants: 1, lifting_results: 1, records: 1, wso_records: 1, intl_rankings: 1, wch_result_files: 1, schedule_revisions: 1, schedule_publications: 1, schedule_drafts: 1, lifters: 1 };

type Removal = { rows: Row; examples: string[]; athlete: SuppressedAthlete; namesakes: Row[]; suppressionId?: string };

describe('removing an athlete', () => {
  it('previews by default and changes nothing', async () => {
    const { ctx, docs } = await storedWorld();
    const before = docs('lifting_results');
    const answer = await run<Removal>(suppression.removeAthlete, actionCtx(ctx), { names: ['Jane Doe'], athleteIds: ['501'] });
    expect(answer).toMatchObject({ dryRun: true, rows: REMOVED, namesakes: [{ athleteId: '777' }] });
    expect(answer.athlete).toEqual({ nameKeys: ['jane doe'], memberIds: ['1001'], athleteIds: ['501'], otherAthleteIds: ['777'], gender: 'Women', birthYear: 2014 });
    expect(answer.examples).toContain(`lifting_results: Jane Doe · ${MEET} · 2026-03-01 · Women's 13 Under Age Group 48kg · USAW`);
    expect(docs('suppressed_athletes')).toEqual([]);
    expect(docs('lifting_results')).toEqual(before);
  });

  it('asks which athlete is meant when Sport80 lists the name', async () => {
    const { ctx } = await storedWorld();
    await expect(run(suppression.removeAthlete, actionCtx(ctx), { names: ['Jane Doe'], dryRun: false })).rejects.toThrow("Pass the athlete's own ids in athleteIds");
    await expect(run(suppression.removeAthlete, actionCtx(ctx), { names: ['?'] })).rejects.toThrow('every spelling');
    await expect(run(suppression.removeAthlete, actionCtx(ctx), { names: ['Jane Doe'], athleteIds: ['5'] })).rejects.toThrow('no athlete is stored');
  });

  it('removes the athlete everywhere, leaves the namesake, and marks the views stale', async () => {
    const { ctx, rows } = await storedWorld();
    const answer = await run<Removal>(suppression.removeAthlete, actionCtx(ctx), { names: ['Jane Doe'], athleteIds: ['501'], dryRun: false });
    expect(answer.rows).toEqual(REMOVED);
    expect(rows('suppressed_athletes')).toEqual([answer.athlete]);
    expect(rows('athletes').map((row) => [row.name, row.memberId])).toEqual([['Jane Doe', '9'], ['Ann Poe', '2']]);
    expect(names(rows('sport80_entrants'))).toEqual(['Ann Poe']);
    expect(rows('lifting_results').map((row) => [row.name, row.lifterId])).toEqual([['Jane Doe', '777'], ['Ann Poe', undefined]]);
    expect(rows('athlete_history').find((row) => row.nameKey === 'jane doe')?.json).not.toContain('501');
    for (const table of ['records', 'wso_records']) expect(rows(table)[0]).not.toHaveProperty('snatchBy');
    expect(rows('intl_rankings')).toEqual([]);
    expect(rows('wch_result_files')[0]?.results).toEqual([{ name: 'Ann Poe', age: 'Youth Women' }]);
    for (const table of ['schedule_revisions', 'schedule_publications', 'schedule_drafts']) expect(rows(table)[0]).toMatchObject({ edits: [edits[1]] });
    expect(rows('schedule_publications')[0]?.added).toEqual(['Ann Poe']);
    expect([rows('lifters'), rows('lifter_names'), rows('lifter_memberships')].map((left) => left.map((row) => row.athleteId))).toEqual([['777'], ['777'], ['777']]);
    const hints = rows('view_hints').map((row) => `${row.kind}:${row.key}`);
    expect(hints).toEqual(expect.arrayContaining([`meet:${MEET}`, 'athlete:jane doe', 'name:Jane Doe', 'table:records', 'table:wso_records', 'table:intl_rankings', 'table:athletes']));
  });

  it.each(['501', '777'])('withholds an inferred result when removing athlete %s until a history confirms ownership', async (athleteId) => {
    const { ctx, rows } = await storedWorld();
    const other = athleteId === '501' ? '777' : '501';
    const unconfirmed = result('Jane Doe', { eventId: 'e2', meet: 'Another Open', date: '2026-05-01' });
    await run(upsertLiftingResults, ctx, { rows: [unconfirmed] });
    await run(linkLifterResults, ctx, { names: [{ nameKey: 'jane doe', histories: [{ athleteId: '501', results: [] }, { athleteId: '777', results: [result('Jane Doe')] }] }] });
    expect(rows('lifting_results').find((row) => row.eventId === 'e2')).toMatchObject({ soleLifterId: '777' });
    await run(suppression.removeAthlete, actionCtx(ctx), { names: ['Jane Doe'], athleteIds: [athleteId], dryRun: false });
    expect(rows('withheld_results')).toMatchObject([{ row: unconfirmed }]);
    await run(upsertLiftingResults, ctx, { rows: [unconfirmed] });
    expect(rows('lifting_results').some((row) => row.eventId === 'e2')).toBe(false);
    await run(linkLifterResults, ctx, { names: [{ nameKey: 'jane doe', histories: [{ athleteId: other, results: [unconfirmed] }] }] });
    expect(rows('lifting_results').find((row) => row.eventId === 'e2')).toMatchObject({ lifterId: other, lifterMatch: 'history' });
  });

  it('can be repeated: the entry stays single and a later sweep finds nothing', async () => {
    const { ctx, rows } = await storedWorld();
    const request = { names: ['Jane Doe'], athleteIds: ['501'], memberIds: ['1001'], gender: 'Women', birthYear: 2014, dryRun: false };
    await run(suppression.add, ctx, { athlete: JANE });
    await run(suppression.add, ctx, { athlete: JANE });
    expect(rows('suppressed_athletes')).toHaveLength(1);
    await run(suppression.removeAthlete, actionCtx(ctx), request);
    expect(rows('suppressed_athletes')).toHaveLength(1);
    expect(await run(suppression.sweep, actionCtx(ctx), { dryRun: false })).toMatchObject({ rows: {} });
  });

  it('lets an athlete back in', async () => {
    const { ctx, docs } = fakeMutationCtx({ suppressed_athletes: listed });
    const id = docs('suppressed_athletes')[0]?._id;
    expect(await run<Row[]>(suppression.list, ctx, {})).toHaveLength(1);
    await run(suppression.allowAgain, ctx, { id });
    expect(docs('suppressed_athletes')).toEqual([]);
    await expect(run(suppression.allowAgain, ctx, { id })).rejects.toThrow('not on the suppression list');
  });
});

describe('results Sport80 lists under a name several athletes share', () => {
  const namesake: Row = { athleteId: '777', name: 'Jane Doe', nameKey: 'jane doe', gender: 'Women', birthYear: 2014, seenAt: '2026-03-01' };
  const source = ({ date, meet, age, bodyWeight, snatchBest, cjBest, total }: Row) => ({ date, meet, age, bodyWeight, snatchBest, cjBest, total });
  const link = (ctx: unknown, listedFor777: Row[], dryRun = false) =>
    run(linkLifterResults, ctx, { dryRun, names: [{ nameKey: 'jane doe', histories: [{ athleteId: '777', results: listedFor777.map(source) }] }] });

  async function withheldImport(extra: Row = {}) {
    const world = fakeMutationCtx({ suppressed_athletes: listed, lifters: [namesake], lifter_names: [{ nameKey: 'jane doe', athleteId: '777' }], ...extra });
    await run(upsertLiftingResults, world.ctx, { rows: [result('Jane Doe')] });
    return world;
  }

  it('does not let a partial history match claim a re-import before the removal sweep reaches it', async () => {
    const { ctx, rows } = await withheldImport({ lifting_results: [storedResult('Jane Doe', { soleLifterId: '777' })] });
    await link(ctx, [result('Jane Doe', { bodyWeight: 47 })]);
    await run(suppression.sweep, actionCtx(ctx), { dryRun: false });
    expect(rows('lifting_results')).toEqual([]);
    expect(rows('withheld_results')).toMatchObject([{ row: result('Jane Doe') }]);
  });

  it('removes a result when history identifies the suppressed owner after the sweep passed it', async () => {
    const stored = storedResult('Jane Doe', { lifterId: '777', lifterMatch: 'history', bodyWeight: 46 });
    const { ctx, docs, rows } = fakeMutationCtx({
      suppressed_athletes: listed, lifting_results: [stored], lifters: [namesake, { ...namesake, athleteId: '501' }],
    });
    await writeHistories(ctx as unknown as MutationCtx, ['jane doe']);
    expect(rows('athlete_history')).toHaveLength(1);
    const page = await run<{ ids: string[] }>(suppression.foundPage, ctx, { table: 'lifting_results', suppressed: listed, cursor: null });
    expect(page.ids).toEqual([]);
    const histories = [{ athleteId: '777', results: [source({ ...stored, bodyWeight: 47 })] }, { athleteId: '501', results: [source(stored)] }];
    await run(linkLifterResults, ctx, { names: [{ nameKey: 'jane doe', histories }] });
    expect(rows('lifting_results')).toEqual([]);
    expect(rows('athlete_history')).toEqual([]);
    expect(rows('athlete_summary')).toEqual([]);
    await run(suppression.removeRows, ctx, { table: 'lifters', suppressed: listed, ids: docs('lifters').map((row) => row._id) });
    await link(ctx, [result('Jane Doe', { bodyWeight: 47 })]);
    expect(rows('lifting_results')).toEqual([]);
    expect(rows('withheld_results')).toEqual([]);
    expect(rows('athlete_history').some((row) => String(row.json).includes('501'))).toBe(false);
  });

  it('reads the suppression list once per batch when inferring owners', async () => {
    const { ctx } = fakeMutationCtx({ suppressed_athletes: listed });
    const query = jest.spyOn((ctx as unknown as MutationCtx).db, 'query');
    await run(markSoleLifterRows, ctx, { names: Array.from({ length: MAX_LINK_NAMES }, (_, index) => `name ${index}`) });
    expect(query.mock.calls.filter(([table]) => table === 'suppressed_athletes')).toHaveLength(1);
  });

  it('does not let a manual match assign a result to a suppressed athlete pending removal', async () => {
    const { ctx, docs } = fakeMutationCtx({ suppressed_athletes: listed, lifters: [{ ...namesake, athleteId: '501' }], lifting_results: [storedResult('Jane Doe')] });
    await expect(run(match, ctx, { resultId: docs('lifting_results')[0]?._id, to: '501' })).rejects.toThrow('suppressed');
  });

  it('keeps a result under an unknown spelling out when a suppressed identity is relinked', async () => {
    const old = storedResult('Jane Smith', { lifterId: '501', lifterMatch: 'history' });
    const { ctx, rows } = fakeMutationCtx({ suppressed_athletes: listed, lifting_results: [old] });
    await run(linkLifterResults, ctx, { names: [{ nameKey: 'jane smith' }] });
    await run(suppression.sweep, actionCtx(ctx), { dryRun: false });
    expect(rows('lifting_results')).toEqual([]);
  });

  it('keeps just one result when history corrects the inferred owner during removal', async () => {
    const { ctx, rows } = await withheldImport({ lifting_results: [storedResult('Jane Doe', { soleLifterId: '501' })] });
    await link(ctx, [result('Jane Doe')]);
    await run(suppression.sweep, actionCtx(ctx), { dryRun: false });
    expect(rows('lifting_results')).toMatchObject([{ lifterId: '777', lifterMatch: 'history' }]);
    expect(rows('withheld_results')).toEqual([]);
  });

  it('are kept aside, not lost, until Sport80 says whose they are', async () => {
    const { ctx, rows } = await withheldImport();
    await run(upsertLiftingResults, ctx, { rows: [result('Jane Doe')] });
    expect(rows('lifting_results')).toEqual([]);
    expect(rows('withheld_results')).toMatchObject([{ nameKey: 'jane doe', row: result('Jane Doe') }]);
    expect(rows('lifter_relinks')).toEqual([{ nameKey: 'jane doe' }]);
    expect(await run(liftersByName, ctx, { nameKeys: ['jane doe'] })).toEqual([{ nameKey: 'jane doe', athleteIds: ['777'], sport80Results: true }]);
  });

  it('appear once Sport80 lists them for the namesake, and stay when the event is read again', async () => {
    const { ctx, rows } = await withheldImport();
    await link(ctx, [result('Jane Doe')], true);
    expect(rows('withheld_results')).toHaveLength(1);
    await link(ctx, [result('Jane Doe')]);
    expect(rows('withheld_results')).toEqual([]);
    expect(rows('lifting_results')).toMatchObject([{ name: 'Jane Doe', lifterId: '777', lifterMatch: 'history' }]);
    await run(upsertLiftingResults, ctx, { rows: [result('Jane Doe', { snatchBest: 41, total: 91 })] });
    expect(rows('lifting_results')).toEqual([]);
    await link(ctx, [result('Jane Doe', { snatchBest: 41, total: 91 })]);
    expect(rows('lifting_results')).toMatchObject([{ total: 91, lifterId: '777' }]);
    expect(rows('withheld_results')).toEqual([]);
  });

  it('never take the namesake’s place when only the suppressed athlete is left in the class', async () => {
    const { ctx, rows } = await withheldImport();
    await link(ctx, [result('Jane Doe')]);
    await run(upsertLiftingResults, ctx, { rows: [result('Jane Doe', { snatchBest: 20, total: 70 }), result('Jane Doe', { age: 'Open' })] });
    expect(rows('lifting_results').map(({ total }) => total)).not.toContain(70);
    expect(rows('withheld_results')).toMatchObject([{ row: { total: 70 } }, { row: { age: 'Open' } }]);
  });

  const moved = result('Jane Doe', { age: 'Open' });
  const others = result('Jane Doe', { snatchBest: 20, total: 70 });
  const prune = (ctx: unknown, listed: Row[]) =>
    run(pruneEventResults, ctx, { eventId: 'e1', keep: listed.map(({ meet, name, age, date }) => ({ meet, name, age, date })), allowShrink: true });

  it('do not keep the namesake in a class they left', async () => {
    const { ctx, rows } = await withheldImport();
    await link(ctx, [result('Jane Doe')]);
    await run(upsertLiftingResults, ctx, { rows: [others, moved] });
    await prune(ctx, [others, moved]);
    await link(ctx, [moved]);
    expect(rows('lifting_results')).toMatchObject([{ age: 'Open', lifterId: '777' }]);
    expect(rows('withheld_results')).toMatchObject([{ row: { total: 70 } }]);
  });

  it('are corrected even when the athlete was allowed again before the correction', async () => {
    const { ctx, docs, rows } = await withheldImport();
    await run(suppression.allowAgain, ctx, { id: docs('suppressed_athletes')[0]?._id });
    await run(upsertLiftingResults, ctx, { rows: [result('Jane Doe', { snatchBest: 41, total: 91 })] });
    await link(ctx, []);
    expect(rows('withheld_results')).toEqual([]);
    expect(rows('lifting_results')).toMatchObject([{ total: 91 }]);
  });

  it('keep waiting when only another class or part of the event is read', async () => {
    const { ctx, rows } = await withheldImport();
    await run(upsertLiftingResults, ctx, { rows: [result('Jane Doe'), moved] });
    await run(upsertLiftingResults, ctx, { rows: [result('Jane Doe')] });
    await run(upsertLiftingResults, ctx, { rows: [others], incomplete: true, allowShrink: true });
    expect(rows('withheld_results').map(({ row }) => (row as Row).total)).toEqual([90, 90, 70]);
  });

  it('stop waiting once a whole read of the event lists the name no more, or spells it differently', async () => {
    const { ctx, rows } = await withheldImport();
    const respelled = result('Jané Doe');
    await run(upsertLiftingResults, ctx, { rows: [respelled] });
    await prune(ctx, [respelled]);
    expect(rows('withheld_results')).toMatchObject([{ row: { name: 'Jané Doe' } }]);
    await prune(ctx, [result('Ann Poe')]);
    expect(rows('withheld_results')).toEqual([]);
  });

  it('move to a corrected date, once', async () => {
    const { ctx, docs, rows } = await withheldImport();
    const corrected = result('Jane Doe', { date: '2026-03-02' });
    await run(upsertLiftingResults, ctx, { rows: [corrected] });
    expect(rows('withheld_results')).toMatchObject([{ row: { date: '2026-03-02' } }]);
    expect(rows('withheld_results')).toHaveLength(1);
    await run(suppression.allowAgain, ctx, { id: docs('suppressed_athletes')[0]?._id });
    await link(ctx, []);
    expect(rows('lifting_results')).toMatchObject([{ date: '2026-03-02' }]);
    expect(rows('lifting_results')).toHaveLength(1);
  });

  it('wait beside those of another year of the event', async () => {
    const { ctx, rows } = await withheldImport({ lifting_results: [storedResult('Jane Doe', { date: '2024-03-01', lifterId: '777', lifterMatch: 'history', total: 80 })] });
    await run(upsertLiftingResults, ctx, { rows: [result('Jane Doe', { date: '2025-03-01', total: 85 })] });
    expect(rows('withheld_results').map(({ row }) => (row as Row).total)).toEqual([90, 85]);
    expect(rows('lifting_results')).toMatchObject([{ date: '2024-03-01', lifterId: '777' }]);
  });

  it('find the namesake under a new spelling of the name, and only under it', async () => {
    const { ctx, rows } = await withheldImport({ suppressed_athletes: [{ ...JANE, nameKeys: ['jane doe', 'jane smith'] }] });
    const respelled = result('Jané Doe');
    await run(upsertLiftingResults, ctx, { rows: [respelled, result('Jane Smith')] });
    expect(await run(liftersByName, ctx, { nameKeys: ['jané doe', 'jane smith'] })).toEqual([
      { nameKey: 'jané doe', athleteIds: ['777'], sport80Results: true },
      { nameKey: 'jane smith', athleteIds: [], sport80Results: true },
    ]);
    const linkRespelled = (listedFor777: Row[]) =>
      run(linkLifterResults, ctx, { names: [{ nameKey: 'jané doe', histories: [{ athleteId: '777', results: listedFor777.map(source) }] }] });
    await linkRespelled([]);
    expect(rows('lifter_names').map(({ nameKey }) => nameKey)).toEqual(['jane doe']);
    await linkRespelled([respelled]);
    expect(rows('lifter_names').map(({ nameKey }) => nameKey)).toEqual(['jane doe', 'jané doe']);
    expect(rows('lifting_results')).toMatchObject([{ name: 'Jané Doe', lifterId: '777' }]);
  });

  it('leave other results under a new spelling as they were while nobody claims the one waiting', async () => {
    const masters = storedResult('Jané Doe', { eventId: 'm1', federation: 'USAMW', age: 'Open' });
    const { ctx, rows } = await withheldImport({ lifting_results: [masters] });
    await run(upsertLiftingResults, ctx, { rows: [result('Jané Doe')] });
    await run(linkLifterResults, ctx, { names: [{ nameKey: 'jané doe', histories: [{ athleteId: '777', results: [] }] }] });
    expect(rows('lifting_results')).toMatchObject([{ eventId: 'm1' }]);
    expect(rows('lifting_results')[0]?.lifterId).toBeUndefined();
  });

  it('leave a row a person matched for a person to settle when other numbers take its place', async () => {
    const { rows } = await withheldImport({ lifting_results: [storedResult('Jane Doe', { lifterId: '777', lifterMatch: 'manual', snatchBest: 30, total: 80 })] });
    expect(rows('lifting_results')).toMatchObject([{ total: 80, identityConflict: 'unmatched', handMatched: true }]);
  });

  it('wait on when adaptive, which the event’s table never lists', async () => {
    const { ctx, rows } = await withheldImport();
    await run(upsertLiftingResults, ctx, { rows: [result('Jane Doe', { age: 'Adaptive Women', adaptive: true })] });
    await prune(ctx, [result('Jane Doe')]);
    expect(rows('withheld_results')).toHaveLength(2);
  });

  it('do not come back from a row its source had dropped', async () => {
    const { ctx, rows } = fakeMutationCtx({ lifters: [namesake], lifter_names: [{ nameKey: 'jane doe', athleteId: '777' }], lifting_results: [storedResult('Jane Doe', { identityConflict: 'unmatched' })] });
    await run<Removal>(suppression.removeAthlete, actionCtx(ctx), { names: ['Jane Doe'], athleteIds: [], dryRun: false });
    expect([rows('lifting_results'), rows('withheld_results')]).toEqual([[], []]);
  });

  it('replace the namesake’s row that a relink had already let go', async () => {
    const { ctx, rows } = await withheldImport({ lifting_results: [storedResult('Jane Doe', { eventId: 'e1', snatchBest: 39, total: 89 })] });
    await link(ctx, [result('Jane Doe')]);
    expect(rows('lifting_results')).toMatchObject([{ total: 90, lifterId: '777' }]);
  });

  it('wait only as the event last listed them', async () => {
    const { ctx, docs, rows } = await withheldImport();
    await run(upsertLiftingResults, ctx, { rows: [result('Jane Doe', { snatchBest: 41, total: 91 })] });
    expect(rows('withheld_results')).toMatchObject([{ row: { total: 91 } }]);
    await run(suppression.allowAgain, ctx, { id: docs('suppressed_athletes')[0]?._id });
    await link(ctx, []);
    expect(rows('lifting_results')).toMatchObject([{ total: 91 }]);
  });

  it('are withheld again when two of the name lift in one class and only one is the namesake', async () => {
    const { ctx, rows } = await withheldImport();
    await link(ctx, [result('Jane Doe')]);
    await run(upsertLiftingResults, ctx, { rows: [result('Jane Doe'), result('Jane Doe', { snatchBest: 30, total: 80 })] });
    expect(rows('lifting_results')).toMatchObject([{ total: 90, lifterId: '777' }]);
    expect(rows('withheld_results')).toMatchObject([{ row: { total: 80 } }]);
  });

  it('wait in line while nobody claims them, then are forgotten', async () => {
    const { ctx, rows } = await withheldImport();
    await link(ctx, []);
    expect([rows('withheld_results').length, rows('lifter_relinks')]).toEqual([1, [{ nameKey: 'jane doe' }]]);
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + WITHHELD_FOR_MS + 1);
    await link(ctx, []);
    expect([rows('lifter_relinks'), rows('lifting_results')]).toEqual([[], []]);
    const judged = [{ nameKey: 'jane doe', heldAt: expect.any(Number), judged: expect.stringMatching(/^[0-9a-f]{64}$/) }];
    expect(rows('withheld_results')).toEqual(judged);
    await run(upsertLiftingResults, ctx, { rows: [result('Jane Doe')] });
    expect(rows('withheld_results')).toEqual(judged);
    await run(upsertLiftingResults, ctx, { rows: [result('Jane Doe', { total: 91 })] });
    expect(rows('withheld_results')).toMatchObject([judged[0], { row: { total: 91 } }]);
  });

  it('replace the namesake’s own row when Sport80 corrects it while both athletes share the class', async () => {
    const { ctx, rows } = await withheldImport();
    await link(ctx, [result('Jane Doe')]);
    const corrected = result('Jane Doe', { snatchBest: 41, total: 91 });
    await run(upsertLiftingResults, ctx, { rows: [corrected, result('Jane Doe', { snatchBest: 30, total: 80 })] });
    expect(rows('withheld_results').map(({ row }) => (row as Row).total)).toEqual([91, 80]);
    await link(ctx, [corrected]);
    expect(rows('lifting_results')).toMatchObject([{ total: 91, lifterId: '777' }]);
    expect(rows('withheld_results').map(({ row }) => (row as Row).total)).toEqual([80]);
  });

  it('are stored in the next runs when one name has more than a run may store', async () => {
    const events = Array.from({ length: 9 }, (_, index) => result('Jane Doe', { eventId: `year-${index}`, date: `2026-0${index + 1}-01`, meet: `Meet ${index}` }));
    const { ctx, rows } = await withheldImport();
    await run(upsertLiftingResults, ctx, { rows: events });
    await link(ctx, [...events, result('Jane Doe')]);
    expect([rows('lifting_results').length, rows('withheld_results').length, rows('lifter_relinks').length]).toEqual([8, 2, 1]);
    await link(ctx, [...events, result('Jane Doe')]);
    expect([rows('lifting_results').length, rows('withheld_results').length]).toEqual([10, 0]);
  });

  it('are read outside Sport80 as the namesake’s when the event already holds their row', async () => {
    const masters = storedResult('Jane Doe', { federation: 'USAMW', age: 'Open', lifterId: '777' });
    const { ctx, rows } = await withheldImport({ lifting_results: [masters] });
    await run(upsertLiftingResults, ctx, { rows: [result('Jane Doe', { federation: 'USAMW', age: 'Open', total: 92 }), result('Jane Doe', { federation: 'USAMW', age: 'Open', eventId: 'e7' })] });
    expect(rows('lifting_results')).toMatchObject([{ total: 92, lifterId: '777' }]);
  });

  it('are held again, once, when the operator names another namesake after they expired', async () => {
    const { ctx, docs, rows } = await withheldImport();
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + WITHHELD_FOR_MS + 1);
    await link(ctx, []);
    await run(suppression.extend, ctx, { id: docs('suppressed_athletes')[0]?._id, otherAthleteIds: ['999'] });
    await run(upsertLiftingResults, ctx, { rows: [result('Jane Doe')] });
    expect(rows('withheld_results').filter(({ row }) => row !== undefined)).toMatchObject([{ row: { total: 90 } }]);
  });

  it('are all stored beside each other when the athlete is allowed again', async () => {
    const { ctx, docs, rows } = await withheldImport();
    await run(upsertLiftingResults, ctx, { rows: [result('Jane Doe'), result('Jane Doe', { snatchBest: 30, total: 80 })] });
    await run(suppression.allowAgain, ctx, { id: docs('suppressed_athletes')[0]?._id });
    await link(ctx, [result('Jane Doe')]);
    expect(rows('lifting_results').map((row) => row.total).sort()).toEqual([80, 90]);
    expect(rows('withheld_results')).toEqual([]);
    expect(rows('lifting_results').map((row) => row.identityConflict)).toEqual(['collision', 'collision']);
  });

  it.each([
    ['a row a person matched', { lifterMatch: 'manual' }],
    ['a row its source dropped', { identityConflict: 'unmatched' }],
    ['a row waiting for a person again', { identityConflict: 'reopened' }],
  ])('leave %s as it was when the athlete is allowed again', async (_what, state) => {
    const beside = storedResult('Jane Doe', { snatchBest: 30, total: 80, ...state });
    const { ctx, docs, rows } = await withheldImport();
    await ctx.db.insert('lifting_results', beside as never);
    await run(suppression.allowAgain, ctx, { id: docs('suppressed_athletes')[0]?._id });
    await link(ctx, []);
    expect(rows('withheld_results')).toEqual([]);
    expect(rows('lifting_results')).toHaveLength(2);
    expect(rows('lifting_results').find(({ total }) => total === 80)).toMatchObject(beside);
  });

  it('are nobody’s, beside the namesake’s own row, when the athlete is allowed again', async () => {
    const own = result('Jane Doe', { snatchBest: 30, total: 80 });
    const { ctx, docs, rows } = await withheldImport();
    await run(upsertLiftingResults, ctx, { rows: [result('Jane Doe'), own] });
    await link(ctx, [own]);
    await run(suppression.allowAgain, ctx, { id: docs('suppressed_athletes')[0]?._id });
    await link(ctx, [own]);
    const released = rows('lifting_results').find(({ total }) => total === 90);
    expect(released).toMatchObject({ identityConflict: 'collision' });
    expect([released?.lifterId, released?.soleLifterId]).toEqual([undefined, undefined]);
    expect(rows('lifting_results').find(({ total }) => total === 80)).toMatchObject({ lifterId: '777' });
  });

  it('keep the match a person made on the same result when others stand beside it', async () => {
    const matched = storedResult('Jane Doe', { lifterMatch: 'manual' });
    const { ctx, docs, rows } = await withheldImport({ lifting_results: [matched, storedResult('Jane Doe', { snatchBest: 30, total: 80 })] });
    await run(suppression.allowAgain, ctx, { id: docs('suppressed_athletes')[0]?._id });
    await link(ctx, []);
    expect(rows('lifting_results').find(({ total }) => total === 90)).toMatchObject({ lifterMatch: 'manual' });
  });

  it('do not wait a second time when a removal withheld them and they expired', async () => {
    const { ctx, rows } = fakeMutationCtx({ lifters: [namesake], lifter_names: [{ nameKey: 'jane doe', athleteId: '777' }], lifting_results: [storedResult('Jane Doe', { legacyId: 'old-1' })] });
    await run<Removal>(suppression.removeAthlete, actionCtx(ctx), { names: ['Jane Doe'], athleteIds: [], dryRun: false });
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + WITHHELD_FOR_MS + 1);
    await link(ctx, []);
    await run(upsertLiftingResults, ctx, { rows: [result('Jane Doe')] });
    expect(rows('withheld_results')).toMatchObject([{ judged: expect.any(String) }]);
  });

  it('are removed for good when no namesake is left', async () => {
    const { ctx, rows } = await withheldImport();
    await run(suppression.sweep, actionCtx(ctx), { dryRun: false });
    expect(rows('withheld_results')).toHaveLength(1);
    const alone = fakeMutationCtx({ suppressed_athletes: [{ ...JANE, otherAthleteIds: [] }], withheld_results: rows('withheld_results') });
    expect(await run(suppression.sweep, actionCtx(alone.ctx), { dryRun: false })).toMatchObject({ rows: { withheld_results: 1 }, examples: [expect.stringContaining('Jane Doe')] });
    expect(alone.rows('withheld_results')).toEqual([]);
  });

  it('are kept aside when a removal finds them stored without a person', async () => {
    const { ctx, rows } = fakeMutationCtx({ lifters: [namesake], lifter_names: [{ nameKey: 'jane doe', athleteId: '777' }], lifting_results: [storedResult('Jane Doe')] });
    const answer = await run<Removal>(suppression.removeAthlete, actionCtx(ctx), { names: ['Jane Doe'], athleteIds: [], dryRun: false });
    expect(answer.examples).toEqual([expect.stringContaining('withheld until Sport80 says whose it is')]);
    expect(rows('lifting_results')).toEqual([]);
    await link(ctx, [result('Jane Doe')]);
    expect(rows('lifting_results')).toMatchObject([{ lifterId: '777' }]);
  });
});

describe('a suppressed athlete who comes back under another name or number', () => {
  const sighting = (extra: Row) => ({ athleteId: '501', membership: '1001', name: 'Jane Doe', gender: 'Women', birthYear: 2014, club: null, wso: null, date: '2026-03-01', ...extra });

  const renamedWorld = () =>
    fakeMutationCtx({
      suppressed_athletes: listed,
      meets: [meetRow],
      athletes: [athlete('Jane Smith', { memberId: '4004' })],
      lifters: [{ athleteId: '888', name: 'Jané Smith', nameKey: 'jané smith', gender: 'Women', seenAt: '2026-01-01' }, { athleteId: '889', name: 'Jane Smith', nameKey: 'jane smith', gender: 'Women', seenAt: '2026-01-01' }],
      lifter_names: [{ nameKey: 'jané smith', athleteId: '888' }, { nameKey: 'jane smith', athleteId: '889' }],
    });
  const renamed = sighting({ name: 'Jane Smith', membership: '4004' });
  const finishing = (scheduled: { name: string }[]) => scheduled.filter(({ name }) => name === 'athleteSuppression:finishRemoval');

  it('is followed: the entry gains the name, the number and the namesakes, and their rows go', async () => {
    const { ctx, docs, rows, scheduled } = renamedWorld();
    await run(upsertLifters, ctx, { sightings: [renamed, sighting({})] });
    expect(names(rows('lifters'))).toEqual(['Jané Smith', 'Jane Smith']);
    const followed = { ...JANE, nameKeys: ['jane doe', 'jane smith'], memberIds: ['1001', '4004'], otherAthleteIds: ['777', '889'] };
    expect(rows('suppressed_athletes')).toEqual([{ ...followed, sweepDue: true }]);
    expect(finishing(scheduled)).toMatchObject([{ delayMs: 0, args: { id: docs('suppressed_athletes')[0]?._id } }]);
    await run(suppression.finishRemoval, actionCtx(ctx), { id: docs('suppressed_athletes')[0]?._id });
    expect(rows('suppressed_athletes')).toEqual([{ ...followed, otherAthleteIds: ['777', '889', '888'] }]);
    expect(rows('athletes')).toEqual([]);
    const before = finishing(scheduled).length;
    await run(upsertLifters, ctx, { sightings: [renamed] });
    expect(finishing(scheduled)).toHaveLength(before);
  });

  it('is removed by the retry when the first removal dies half way', async () => {
    const { ctx, docs, rows, scheduled } = renamedWorld();
    await run(upsertLifters, ctx, { sightings: [renamed] });
    const id = docs('suppressed_athletes')[0]?._id;
    const dying = { ...actionCtx(ctx), runQuery: (reference: never, args: unknown) => (getFunctionName(reference).endsWith('foundPage') ? Promise.reject(new Error('died')) : actionCtx(ctx).runQuery(reference, args)) };
    await expect(run(suppression.finishRemoval, dying, { id })).rejects.toThrow('died');
    expect(names(rows('athletes'))).toEqual(['Jane Smith']);
    expect(finishing(scheduled).at(-1)).toMatchObject({ delayMs: 15 * 60 * 1_000, args: { id, attempt: 1 } });
    await run(suppression.finishRemoval, actionCtx(ctx), { id, attempt: 1 });
    expect(rows('athletes')).toEqual([]);
    expect(await run(suppression.finishRemoval, actionCtx(ctx), { id, attempt: 2 })).toBeNull();
  });

  it('stays due when the entry changed while its rows were removed', async () => {
    const { ctx, docs, rows } = fakeMutationCtx({ suppressed_athletes: [{ ...JANE, sweepDue: true }] });
    const id = docs('suppressed_athletes')[0]?._id;
    expect(await run(suppression.settle, ctx, { id, swept: { ...JANE, nameKeys: [] } })).toBe(false);
    expect(rows('suppressed_athletes')).toMatchObject([{ sweepDue: true }]);
  });

  it('is no longer followed once allowed again', async () => {
    const { ctx, docs } = fakeMutationCtx({ suppressed_athletes: listed });
    const id = docs('suppressed_athletes')[0]?._id;
    await run(suppression.allowAgain, ctx, { id });
    expect(await run(suppression.finishRemoval, actionCtx(ctx), { id })).toBeNull();
    expect(await run(suppression.extend, ctx, { id, otherAthleteIds: ['5'] })).toBeNull();
  });

  it('is listed beside an identity too alike to tell apart, which the operator can clear', async () => {
    const { ctx, docs, rows } = fakeMutationCtx({ suppressed_athletes: listed });
    const alike = sighting({ athleteId: '999', membership: '5005' });
    await run(upsertLifters, ctx, { sightings: [alike] });
    expect(rows('lifters')).toEqual([]);
    expect(rows('suppressed_athletes')).toEqual([{ ...JANE, unsureAthleteIds: ['999'] }]);
    await run(suppression.extend, ctx, { id: docs('suppressed_athletes')[0]?._id, otherAthleteIds: ['999'] });
    await run(upsertLifters, ctx, { sightings: [alike] });
    expect(names(rows('lifters'))).toEqual(['Jane Doe']);
    expect(rows('suppressed_athletes')).toEqual([{ ...JANE, otherAthleteIds: ['777', '999'], unsureAthleteIds: [] }]);
  });

  it('is told apart from a new namesake of another age', async () => {
    const { ctx, rows } = fakeMutationCtx({ suppressed_athletes: listed });
    await run(upsertLifters, ctx, { sightings: [sighting({ athleteId: '999', membership: '5005', birthYear: 1980 })] });
    expect(names(rows('lifters'))).toEqual(['Jane Doe']);
    expect(rows('suppressed_athletes')).toMatchObject([{ otherAthleteIds: ['777', '999'] }]);
  });
});

describe('the list', () => {
  it('refuses an entry it could no longer read back', async () => {
    const full = Array.from({ length: SUPPRESSED_ATHLETES_MAX }, (_, index) => ({ ...JANE, athleteIds: [`x${index}`] }));
    const { ctx } = fakeMutationCtx({ suppressed_athletes: full });
    await expect(run(suppression.add, ctx, { athlete: JANE })).rejects.toThrow('the suppression list holds its most');
  });

  it('finds a namesake Sport80 spells with other accents', async () => {
    const { ctx } = fakeMutationCtx({ lifters: [{ athleteId: '888', name: 'Jané Doe', nameKey: 'jané doe', seenAt: '2026-01-01' }], lifter_names: [{ nameKey: 'jané doe', athleteId: '888' }] });
    expect(await run<Removal>(suppression.removeAthlete, actionCtx(ctx), { names: ['Jane Doe'] })).toMatchObject({ namesakes: [{ athleteId: '888' }], athlete: { otherAthleteIds: ['888'] } });
  });
});

describe('an organizer’s work on a meet', () => {
  const work = (athleteKeyOfEdit: string) => [{ kind: 'addAthlete', athlete: athleteKeyOfEdit, toSession: 1, toPlatform: 'Red' }];
  const remove = (ctx: unknown) => run(suppression.removeAthlete, actionCtx(ctx), { names: ['Jane Doe'], athleteIds: ['501'], dryRun: false });
  const identities = {
    lifters: [{ athleteId: '501', name: 'Jane Doe', nameKey: 'jane doe', gender: 'Women', birthYear: 2014, seenAt: '2026-03-01' }, { athleteId: '777', name: 'Jane Doe', nameKey: 'jane doe', gender: 'Women', birthYear: 2014, seenAt: '2026-03-01' }],
    lifter_names: [{ nameKey: 'jane doe', athleteId: '501' }, { nameKey: 'jane doe', athleteId: '777' }],
    lifter_memberships: [{ membership: '1001', athleteId: '501' }, { membership: '9009', athleteId: '777' }],
  };

  it('keeps every other edit, the options and a new version when an entrant of the meet is removed', async () => {
    const { ctx, rows } = fakeMutationCtx({ ...identities, meets: [meetRow], athletes: [athlete('Jane Doe')], schedule_revisions: [{ meet: MEET, revision: 3, options: { platforms: ['Red'] }, edits, base: 'entries' }] });
    await remove(ctx);
    expect(rows('schedule_revisions')).toEqual([{ meet: MEET, revision: 4, options: { platforms: ['Red'] }, edits: [edits[1]], base: 'entries' }]);
  });

  it('reads a meet’s entrants once for all the schedules a call changes', async () => {
    const schedules = Array.from({ length: 5 }, (_, index) => ({ meet: MEET, userId: `u${index}`, edits, options: {} }));
    const { ctx, docs, rows } = fakeMutationCtx({ meets: [meetRow], athletes: [athlete('Jane Doe')], schedule_drafts: schedules });
    const query = jest.spyOn((ctx as unknown as { db: { query: (table: string) => unknown } }).db, 'query');
    await run(suppression.removeRows, ctx, { table: 'schedule_drafts', suppressed: [JANE], ids: docs('schedule_drafts').map((row) => row._id) });
    expect(rows('schedule_drafts').map((row) => row.edits)).toEqual(schedules.map(() => [edits[1]]));
    expect(query.mock.calls.filter(([table]) => table === 'athletes').length).toBeLessThanOrEqual(2);
  });

  it.each([
    ['an entrant of another age', '3003', { athletes: [athlete('Jane Doe', { memberId: '3003', age: 40 })] }],
    ['a member Sport80 knows', '9009', {}],
  ])('keeps the edits of a namesake who is %s', async (_who, memberId, stored) => {
    const kept = work(`${memberId}|jane doe`);
    const { ctx, rows } = fakeMutationCtx({ ...identities, meets: [meetRow], ...stored, schedule_drafts: [{ meet: MEET, userId: 'u', edits: [...kept, edits[0]] }] });
    await remove(ctx);
    expect(rows('schedule_drafts')).toMatchObject([{ edits: kept }]);
  });
});

describe('every table', () => {
  const removedWithResults = ['athlete_history', 'athlete_summary', 'search_shard_pending'];
  const removedWithTheIdentity = ['lifter_names', 'lifter_memberships'];
  const rebuiltFromTheTables = ['views', 'view_chunks', 'view_hints', 'view_state', 'lifter_relinks', 'data_versions'];
  const ownedByAUser = ['saved_sessions', 'meet_submissions', 'meet_submission_files'];
  const withoutAthletes = [
    'suppressed_athletes', 'lifter_sync', 'meets', 'qualifying_totals', 'saved_session_revisions', 'saved_session_resets', 'meet_result_titles', 'session_schedule', 'standards', 'deleted_users',
    'meet_submission_upload_urls', 'meet_organizers', 'schedule_builder_loads', 'schedule_builder_searches', 'sport80_entrant_checks', 'entitlements', 'entitlement_syncs', 'access_passes',
    'connector_clients', 'connector_grants', 'device_logins', 'api_tokens', 'user_preferences', 'policy_acceptances', 'age_groups', 'cron_status', 'watched_pages', 'entry_targets',
  ];

  it('is swept, or is known not to need it', () => {
    const known = [...Object.keys(REMOVED), 'withheld_results', ...removedWithResults, ...removedWithTheIdentity, ...rebuiltFromTheTables, ...ownedByAUser, ...withoutAthletes];
    expect(Object.keys(schema.tables).sort()).toEqual(known.sort());
  });
});
