import { afterEach, expect, it, vi } from 'vitest';
import { api, internal } from '../../convex/_generated/api';
import { chunks } from '../../convex/lib/concurrency';
import { describeFailure } from '../../convex/lib/cronAlerts';
import { itemAt } from '../../convex/lib/json';
import { MAX_NAME_LIST_LEN } from '../../convex/lib/requestLimits';
import { natKey } from '../../convex/lib/viewKeys';
import { storedViews } from './viewOracle';
import { advanceClock, chaosBackend, injectedFailure, installChaosClock, interruptBeforeSteps, runAllJobsInScheduledOrder, withActionSteps } from './world';

installChaosClock(Date.parse('2026-10-15T12:00:00Z'));
afterEach(() => { vi.unstubAllGlobals(); });

const pass = 'fixture';
const meet = 'Riverbend Open';
const age = "Open Women's 63kg";
const name = 'Avery Vale';
const first = { eventId: '910001', date: '2026-09-12', meet, name, age, bodyWeight: 58.2, snatchBest: 63, cjBest: 80, total: 143, federation: 'USAW', adaptive: false };
const corrected = { ...first, snatchBest: 64, cjBest: 82, total: 146 };
const ranking = { pass, federation: 'USAW', ageCategory: age };

async function backend() {
  const t = chaosBackend();
  await t.run(async (ctx) => { await ctx.db.insert('access_passes', { current: pass, previous: null, rotatedAt: Date.now() }); });
  return t;
}

it('keeps every distinct performance independent of source order and ranks namesakes only after history confirmation', async () => {
  vi.useFakeTimers({ now: Date.now(), toFake: ['Date', 'setTimeout'] });
  const a = { ...first, age: 'Open' };
  const b = { ...a, bodyWeight: 93.1, snatchBest: 111, cjBest: 140, total: 251 };
  const prior = { ...a, date: '2025-09-13', snatchBest: 60, total: 140 };
  const open = { ...ranking, ageCategory: 'Open' };
  const answers = new Set<string>();
  for (const rows of [[a, b, prior], [prior, b, a], [a, prior, b], [b, prior, a], [prior, a, b], [b, a, prior]]) {
    const t = await backend();
    expect(await t.mutation(internal.ingest.upsertLiftingResults, { rows })).toMatchObject({ inserted: 3, ambiguous: 2 });
    await t.mutation(internal.views.markHistoriesReady, {});
    const history = await t.query(api.results.byNames, { names: [name], pass });
    const results = await t.query(api.results.byMeet, { meet, pass });
    const ranked = await t.query(api.reference.nationalRankings, open);
    answers.add(JSON.stringify([history, results, ranked]));
    expect(JSON.parse(results.json ?? 'null')).toMatchObject([
      { date: '2026-09-12', body_weight: 58.2, total: 143, identity_conflict: true },
      { date: '2026-09-12', body_weight: 93.1, total: 251, identity_conflict: true },
      { date: '2025-09-13', total: 140 },
    ]);
    expect(JSON.parse(history.json)).toMatchObject([{ date: '2025-09-13', total: 140 }]);
    expect(JSON.parse(ranked.json ?? 'null')).toEqual([{ name, total: 140, rank: 1 }]);
    expect(await t.query(api.results.yearBests, { pass, name, cutoffDate: '2026-01-01' })).toEqual({ best_snatch: 0, best_cj: 0, best_total: 0 });
    const replay = await t.mutation(internal.ingest.upsertLiftingResults, { rows: [...rows].reverse() });
    expect(replay).toMatchObject({ inserted: 0, updated: 0, duplicates: 0, unchanged: 3, ambiguous: 2 });
    const sightings = ['10', '20'].map((athleteId) => ({ athleteId, name, membership: null, date: a.date, gender: null, birthYear: null, club: null, wso: null }));
    await t.mutation(internal.ingest.upsertLifters, { sightings });
    const histories = [{ athleteId: '10', results: [sourceOf(prior), sourceOf(a)] }, { athleteId: '20', results: [sourceOf(b)] }];
    await t.mutation(internal.ingest.linkLifterResults, { names: [{ nameKey: 'avery vale', histories }] });
    expect(await t.mutation(internal.ingest.upsertLiftingResults, { rows })).toMatchObject({ unchanged: 3, ambiguous: 0 });
    const choice = await t.query(api.results.athlete, { name, pass });
    expect(choice).toMatchObject({ kind: 'choose', other_results: 0, lifters: [{ id: '10', results: 2 }, { id: '20', results: 1 }] });
    expect(JSON.parse((await t.query(api.reference.nationalRankings, open)).json ?? 'null')).toEqual([{ name, total: 251, rank: 1 }, { name, total: 143, rank: 2 }]);
    const correction = { ...corrected, age: 'Open' };
    const revised = rows.map((row) => row === a ? correction : row);
    expect(await t.mutation(internal.ingest.upsertLiftingResults, { rows: revised })).toMatchObject({ updated: 1, unchanged: 2, ambiguous: 1 });
    expect(JSON.parse((await t.query(api.results.byMeet, { meet, pass })).json ?? 'null')).toMatchObject([
      { total: 146, identity_conflict: true }, { total: 251, lifter_id: '20' }, { total: 140, lifter_id: '10' },
    ]);
    expect(JSON.parse((await t.query(api.results.byNames, { names: [name], pass })).json)).toMatchObject([{ total: 251, lifter_id: '20' }, { total: 140, lifter_id: '10' }]);
    const confirmed = [{ athleteId: '10', results: [sourceOf(prior), sourceOf(correction)] }, { athleteId: '20', results: [sourceOf(b)] }];
    await t.mutation(internal.ingest.linkLifterResults, { names: [{ nameKey: 'avery vale', histories: confirmed }] });
    expect(await t.mutation(internal.ingest.upsertLiftingResults, { rows: revised.reverse() })).toMatchObject({ inserted: 0, updated: 0, unchanged: 3, ambiguous: 0 });
    expect(JSON.parse((await t.query(api.reference.nationalRankings, open)).json ?? 'null')).toEqual([{ name, total: 251, rank: 1 }, { name, total: 146, rank: 2 }]);
  }
  expect(answers.size).toBe(1);
});

const storedMeet = ({ meet, eventId, date }: typeof first) => ({ name: meet, venueName: 'Fixture Hall', venueStreet: '1 Test St', venueCity: 'Columbus', venueState: 'OH', venueZip: '43004', timeZone: 'America/New_York', startDate: date, endDate: date, status: 'completed' as const, federation: 'USAW', sourceId: eventId, updatedAt: 1 });
const sighting = (athleteId: string) => ({ athleteId, name, membership: null, date: first.date, gender: null, birthYear: null, club: null, wso: null });
const sourceOf = ({ date, meet, age, bodyWeight, snatchBest, cj3, cjBest, total }: typeof first & { cj3?: number }) => ({ date, meet, age, bodyWeight, snatchBest, cj3, cjBest, total });
const heavier = { ...first, bodyWeight: 60.1, snatchBest: 111, cjBest: 140, total: 251 };

it('places unresolved lifters without crediting them, and counts what the meet lists in its own figures', async () => {
  const t = await backend();
  const zoe = { ...first, name: 'Zoe Last', snatchBest: 60, total: 140 };
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [first, heavier, zoe] });
  const medals = (members: string[]) => t.query(api.results.groupMedals, { meets: [meet], members, pass });
  expect(await medals(['Zoe Last'])).toEqual([{ year: '2026', gold: 0, silver: 0, bronze: 1 }]);
  expect(await medals([name])).toEqual([{ year: '2026', gold: 0, silver: 0, bronze: 0 }]);
  expect(await t.query(api.results.meetSummaries, { meets: [meet], pass })).toMatchObject([{ athletes: 3, average_total: 178 }]);
  expect(JSON.parse((await t.query(api.meets.attendance, { meets: [meet] })).json)).toMatchObject([{ lifters: 2 }]);
  await t.run(async (ctx) => {
    for (const name of [first.name, zoe.name]) {
      await ctx.db.insert('athletes', { meet, name, memberId: '', age: 25, club: `${name} Club`, wso: 'Fixture', gender: 'Women', weightClass: '63kg', entryTotal: 0, adaptive: false });
    }
  });
  expect(await t.query(api.reference.clubMeetStats, { meet, club: 'Zoe Last Club', pass })).toMatchObject({
    athlete_results: [{ name: 'Zoe Last', snatch_medal: 'bronze', cj_medal: 'silver', total_medal: 'bronze' }],
  });
  expect(await t.query(api.reference.clubMeetStats, { meet, club: `${name} Club`, pass })).toMatchObject({ total_athletes: 1, athlete_results: [], total_weight_lifted: 0 });
});

it('merges copies of one performance stored under nearby dates and keeps the confirmed link', async () => {
  for (const linkedDate of ['2026-09-12', '2026-09-14']) {
    const t = await backend();
    await t.run(async (ctx) => {
      for (const date of ['2026-09-12', '2026-09-14']) {
        await ctx.db.insert('lifting_results', { ...first, date, nameKey: 'avery vale', ...(date === linkedDate ? { lifterId: '10', lifterMatch: 'history' as const } : {}) });
      }
    });
    expect(await t.mutation(internal.ingest.upsertLiftingResults, { rows: [first] })).toMatchObject({ duplicates: 1, ambiguous: 0 });
    expect(await t.run(async (ctx) => (await ctx.db.query('lifting_results').collect()).map((row) => [row.date, row.lifterId, row.identityConflict ?? 'none']))).toEqual([[first.date, '10', 'none']]);
  }
});

it('stores new rows of a partial table beside an old unmatched row, which deleting the group and replaying resolves', async () => {
  const t = await backend();
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [first] });
  const pair = [corrected, heavier];
  expect(await t.mutation(internal.ingest.upsertLiftingResults, { rows: pair })).toMatchObject({ ambiguous: 3 });
  const rows = [...pair, { ...first, name: 'Zoe Last' }];
  expect(await t.mutation(internal.ingest.upsertLiftingResults, { rows, incomplete: true })).toMatchObject({ inserted: 1, updated: 0, unchanged: 2 });
  await t.mutation(internal.ingest.deleteLiftingResults, { keys: [{ eventId: first.eventId, meet, name, age }] });
  expect(await t.mutation(internal.ingest.upsertLiftingResults, { rows })).toMatchObject({ inserted: 2, unchanged: 1, ambiguous: 2 });
  await t.mutation(internal.ingest.upsertLifters, { sightings: [sighting('10'), sighting('20')] });
  const histories = [{ athleteId: '10', results: [sourceOf(corrected)] }, { athleteId: '20', results: [sourceOf(heavier)] }];
  await t.mutation(internal.ingest.linkLifterResults, { names: [{ nameKey: 'avery vale', histories }] });
  expect(await t.mutation(internal.ingest.upsertLiftingResults, { rows })).toMatchObject({ unchanged: 3, ambiguous: 0 });
});

it('relinks the remaining row once its conflict is cleared', async () => {
  const t = await backend();
  await t.mutation(internal.ingest.upsertLifters, { sightings: [sighting('10')] });
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [first, heavier] });
  await t.mutation(internal.ingest.linkLifterResults, { names: [{ nameKey: 'avery vale', histories: [{ athleteId: '10', results: [] }] }] });
  const queued = () => t.run(async (ctx) => (await ctx.db.query('lifter_relinks').collect()).map((row) => row.nameKey));
  expect(await queued()).toEqual(['avery vale']);
  await t.run(async (ctx) => {
    for (const row of await ctx.db.query('lifting_results').collect()) if (row.total === 251) await ctx.db.delete(row._id);
  });
  expect(await t.mutation(internal.ingest.upsertLiftingResults, { rows: [first] })).toMatchObject({ updated: 1, ambiguous: 0 });
  expect(await queued()).toEqual(['avery vale']);
  await t.mutation(internal.ingest.linkLifterResults, { names: [{ nameKey: 'avery vale', histories: [{ athleteId: '10', results: [sourceOf(first)] }] }] });
  expect(await t.run(async (ctx) => (await ctx.db.query('lifting_results').collect()).map((row) => row.lifterId))).toEqual(['10']);
});

it('falls back to the latest confirmed meet when the newest results are unresolved', async () => {
  const t = await backend();
  const prior = { ...first, eventId: '900000', meet: 'Earlier Open', date: '2024-09-13', snatchBest: 60, total: 140 };
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [prior, first, heavier] });
  await t.mutation(internal.views.markHistoriesReady, {});
  const bests = await t.query(api.results.bests, { pass, names: [name], cutoffDate: '2025-10-15', latestWhenEmpty: true });
  expect(JSON.stringify(bests)).toContain('"best_total":140');
  const newest = async (t: Awaited<ReturnType<typeof backend>>) => JSON.parse((await t.query(api.results.byNames, { names: [name], latestOnly: true, pass })).json);
  expect(await newest(t)).toMatchObject([{ total: 140 }]);
});

it('queues an unchanged unresolved row on every read, so a history that lags the table still links it', async () => {
  const t = await backend();
  await t.mutation(internal.ingest.upsertLifters, { sightings: [sighting('10'), sighting('20')] });
  const rows = [corrected, heavier];
  await t.mutation(internal.ingest.upsertLiftingResults, { rows });
  const relink = (own: typeof first) => t.mutation(internal.ingest.linkLifterResults, {
    names: [{ nameKey: 'avery vale', histories: [{ athleteId: '10', results: [sourceOf(own)] }, { athleteId: '20', results: [sourceOf(heavier)] }] }],
  });
  await relink(first);
  expect(await t.mutation(internal.ingest.upsertLiftingResults, { rows })).toMatchObject({ unchanged: 2, ambiguous: 1 });
  expect(await t.run(async (ctx) => (await ctx.db.query('lifter_relinks').collect()).map((row) => row.nameKey))).toEqual(['avery vale']);
  await relink(corrected);
  expect(await t.mutation(internal.ingest.upsertLiftingResults, { rows })).toMatchObject({ unchanged: 2, ambiguous: 0 });
  expect(await t.run(async (ctx) => (await ctx.db.query('lifter_relinks').collect()).length)).toBe(0);
});

it('gives an unresolved row no place when its division and entries leave the weight class open', async () => {
  const t = await backend();
  const open = (row: typeof first) => ({ ...row, age: 'Open' });
  const zoe = { ...first, name: 'Zoe Last', snatchBest: 70, total: 150 };
  await t.run(async (ctx) => {
    for (const [name, weightClass] of [[first.name, '58kg'], [first.name, '94kg'], [zoe.name, '58kg']] as const) {
      await ctx.db.insert('athletes', { meet, name, memberId: '', age: 25, club: 'Fixture Club', wso: 'Fixture', gender: 'Women', weightClass, entryTotal: 0, adaptive: false });
    }
  });
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [first, heavier, zoe].map(open) });
  expect(await t.query(api.results.groupMedals, { meets: [meet], members: [zoe.name], pass })).toMatchObject([{ gold: 1 }]);
  expect(await t.query(api.reference.clubMeetStats, { meet, club: 'Fixture Club', pass })).toMatchObject({ athlete_results: [{ name: zoe.name, total_medal: 'gold' }] });
});

it('places each meet by its own roster when one call asks for several', async () => {
  const t = await backend();
  const other = { eventId: '910002', meet: 'Lakeside Open' };
  const zoe = { ...first, name: 'Zoe Last', age: 'Open', snatchBest: 60, total: 140 };
  const cy = { ...zoe, ...other, name: 'Cy Fixture' };
  await t.run(async (ctx) => {
    for (const [at, name, weightClass] of [[meet, first.name, '63kg'], [meet, zoe.name, '63kg'], [other.meet, first.name, '58kg'], [other.meet, zoe.name, '58kg'], [other.meet, cy.name, '58kg']] as const) {
      await ctx.db.insert('athletes', { meet: at, name, memberId: '', age: 25, club: 'Fixture Club', wso: 'Fixture', gender: 'Women', weightClass, entryTotal: 0, adaptive: false });
    }
  });
  const unentered = { ...zoe, name: 'Uma Unentered' };
  await t.run(async (ctx) => {
    await ctx.db.insert('athletes', { meet: other.meet, name: unentered.name, memberId: '', age: 25, club: 'Fixture Club', wso: 'Fixture', gender: 'Women', weightClass: '63kg', entryTotal: 0, adaptive: false });
  });
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [{ ...first, age: 'Open' }, { ...heavier, age: 'Open' }, zoe, { ...unentered, total: 260, snatchBest: 120, cjBest: 140 }, { ...zoe, ...other, total: 150, snatchBest: 70 }, cy] });
  const medals = (meets: string[], member: string) => t.query(api.results.groupMedals, { meets, members: [member], pass });
  expect(await medals([meet], zoe.name)).toEqual([{ year: '2026', gold: 0, silver: 0, bronze: 1 }]);
  for (const meets of [[meet, other.meet], [other.meet, meet]]) {
    expect(await medals(meets, zoe.name)).toEqual([{ year: '2026', gold: 1, silver: 0, bronze: 1 }]);
    expect(await medals(meets, cy.name)).toEqual([{ year: '2026', gold: 0, silver: 1, bronze: 0 }]);
  }
});

const filler = Array.from({ length: 199 }, (_, i) => `Fixture ${String(i).padStart(3, '0')}`);

function mockMeet(source: typeof first[], complete = true) {
  const event = { meet, start_date: first.date, action: [{ route: '/events/910001' }] };
  const table = source.map((row) => ({ lifter: row.name, age_category: row.age, body_weight_kg: row.bodyWeight, best_snatch: row.snatchBest, best_cj: row.cjBest, total: row.total }));
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.endsWith('/public/rankings/')) return new Response('<script>window.env = {"RANKINGS_DOMAIN_URL":"https://example.test","SERVICES_API_PUBLIC_KEY":"fixture"};</script>');
    if (new URL(url).pathname === '/api/events/table/data') return Response.json({ data: [event], total: 1 });
    return Response.json({ data: table, total: complete ? table.length : undefined });
  });
}

it('never replaces a stored performance from a partial table, then accepts the complete correction', async () => {
  const t = await backend();
  const sync = () => t.action(internal.scrapers.sport80.run, { only: ['910001'], years: [2026] });
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [first] });
  mockMeet([corrected], false);
  await expect(sync()).rejects.toThrow('Riverbend Open');
  expect(JSON.parse((await t.query(api.results.byNames, { names: [name], pass })).json)).toMatchObject([{ total: 143 }]);
  const added = filler.map((name) => ({ ...first, name }));
  mockMeet([corrected, heavier, ...added], false);
  const partial = await sync().then(() => '', String);
  expect(partial).toContain('2 results held back');
  expect(partial).toContain('stale results not deleted');
  const stored = await t.run(async (ctx) => (await ctx.db.query('lifting_results').collect()).map((row) => [row.name, row.total, row.identityConflict ?? 'none']));
  expect(stored.sort()).toEqual([[name, 143, 'none'], ...filler.map((name) => [name, 143, 'none'])]);
  mockMeet([first, heavier], false);
  const both = await sync().then(() => '', String);
  await expect(t.action(internal.unresolvedResults.health, {})).rejects.toThrow('Riverbend Open (event 910001), 2 unresolved');
  expect(both).toContain('stale results not deleted');
  await t.run(async (ctx) => {
    for (const row of await ctx.db.query('lifting_results').collect()) if (row.total === 251) await ctx.db.delete(row._id);
  });
  mockMeet([corrected, ...added]);
  expect((await sync()).outcomes).toMatchObject([{ updated: 1, inserted: 0 }]);
  expect(JSON.parse((await t.query(api.results.byNames, { names: [name], pass })).json)).toMatchObject([{ total: 146 }]);
});

it('keeps separate divisions in stable order without treating them as namesake conflicts', async () => {
  const junior = { ...first, age: "Junior Women's 63kg" };
  const answers = new Set<string>();
  for (const rows of [[first, junior], [junior, first]]) {
    const t = await backend();
    expect(await t.mutation(internal.ingest.upsertLiftingResults, { rows })).toMatchObject({ inserted: 2, ambiguous: 0 });
    answers.add((await t.query(api.results.byNames, { names: [name], pass })).json);
  }
  expect(answers.size).toBe(1);
});

it('deletes withdrawn results and keeps the unresolved ones when the first and last source rows collide across the batch boundary', async () => {
  const t = await backend();
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [{ ...first, name: 'Withdrawn', snatchBest: 120, total: 200 }] });
  const source = [first, ...filler.map((name) => ({ ...first, name })), corrected];
  for (const rows of [source, [...source].reverse()]) {
    mockMeet(rows);
    expect((await t.action(internal.scrapers.sport80.run, { only: ['910001'], years: [2026] })).failed).toEqual([]);
    const listed = JSON.parse((await t.query(api.results.byMeet, { meet, pass })).json ?? 'null');
    expect(listed.filter((row: { name: string }) => row.name === name)).toMatchObject([{ total: 143, identity_conflict: true }, { total: 146, identity_conflict: true }]);
    expect(await t.run(async (ctx) => (await ctx.db.query('lifting_results').collect()).length)).toBe(201);
  }
  const other = { ...first, name: 'Zoe Last' };
  for (const rows of [[other], [other, { ...first, age: 'Junior', snatchBest: 65, total: 145 }]]) {
    mockMeet(rows);
    expect((await t.action(internal.scrapers.sport80.run, { only: ['910001'], years: [2026], allowShrink: true })).failed).toEqual([]);
    await expect(t.action(internal.unresolvedResults.health, {})).rejects.toThrow('2 result(s) of 1 meet(s)');
    expect((await t.query(api.results.byMeet, { meet, pass })).json).not.toContain('identity_conflict');
    const kept = await t.run(async (ctx) => (await ctx.db.query('lifting_results').collect()).filter((row) => row.identityConflict === 'unmatched').map((row) => row.total));
    expect(kept.sort()).toEqual([143, 146]);
  }
  await runAllJobsInScheduledOrder(t, 100);
  expect(JSON.parse((await t.query(api.reference.nationalRankings, ranking)).json ?? 'null')).toEqual([{ name: other.name, total: 143, rank: 1 }]);
});

it('keeps a confirmed link when a second row arrives, then links both to a lifter whose own history alone holds the two', async () => {
  const t = await backend();
  await t.mutation(internal.ingest.upsertLifters, { sightings: [sighting('10'), sighting('20')] });
  const relink = (own: typeof first[], others: typeof first[] = []) => t.mutation(internal.ingest.linkLifterResults, {
    names: [{ nameKey: 'avery vale', histories: [{ athleteId: '10', results: own.map(sourceOf) }, { athleteId: '20', results: others.map(sourceOf) }] }],
  });
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [first] });
  await relink([first]);
  const rows = [first, corrected];
  const links = () => t.run(async (ctx) => (await ctx.db.query('lifting_results').collect()).map((row) => [row.total, row.lifterId ?? 'none']));
  expect(await t.mutation(internal.ingest.upsertLiftingResults, { rows })).toMatchObject({ ambiguous: 1 });
  expect(await links()).toEqual([[143, '10'], [146, 'none']]);
  await relink(rows, [corrected]);
  expect(await links()).toEqual([[143, '10'], [146, 'none']]);
  await relink(rows);
  expect(await links()).toEqual([[143, '10'], [146, '10']]);
  expect(await t.mutation(internal.ingest.upsertLiftingResults, { rows })).toMatchObject({ unchanged: 2, ambiguous: 0 });
  await runAllJobsInScheduledOrder(t, 100);
  expect(JSON.parse((await t.query(api.reference.nationalRankings, ranking)).json ?? 'null')).toEqual([{ name, total: 146, rank: 1 }]);
});

it('tells rows with the same best lifts apart by body weight and attempts, and links none a history does not hold exactly', async () => {
  const missed = { ...first, cj3: -85 };
  const passed = { ...first, cj3: 0 };
  const unweighed = { ...missed, bodyWeight: 58.9 };
  const cases = [
    { rows: [missed, passed], ten: [missed], twenty: [passed], linked: ['10', '20'] },
    { rows: [missed, unweighed], ten: [missed, unweighed], twenty: [], linked: ['10', '10'] },
    { rows: [missed, passed], ten: [missed, passed], twenty: [passed], linked: ['10', 'none'] },
    { rows: [missed, passed], ten: [first], twenty: [unweighed], linked: ['none', 'none'] },
  ];
  for (const { rows, ten, twenty, linked } of cases) for (const reversed of [false, true]) {
    const t = await backend();
    const read = reversed ? [...rows].reverse() : rows;
    await t.mutation(internal.ingest.upsertLifters, { sightings: [sighting('10'), sighting('20')] });
    await t.mutation(internal.ingest.upsertLiftingResults, { rows: read });
    await t.mutation(internal.ingest.linkLifterResults, { names: [{ nameKey: 'avery vale', histories: [{ athleteId: '10', results: ten.map(sourceOf) }, { athleteId: '20', results: twenty.map(sourceOf) }] }] });
    expect(await t.mutation(internal.ingest.upsertLiftingResults, { rows: read })).toMatchObject({ unchanged: 2, ambiguous: linked.filter((lifter) => lifter === 'none').length });
    const stored = await t.run((ctx) => ctx.db.query('lifting_results').collect());
    expect(rows.map((row) => stored.find((doc) => doc.cj3 === row.cj3 && doc.bodyWeight === row.bodyWeight)?.lifterId ?? 'none')).toEqual(linked);
  }
});

it('links corrected rows again when a namesake or a whole new table arrives in the same read', async () => {
  const relink = (t: Awaited<ReturnType<typeof backend>>, read: typeof first[]) => t.mutation(internal.ingest.linkLifterResults, {
    names: [{ nameKey: 'avery vale', histories: ([['10', 143], ['20', 251]] as const).map(([athleteId, total]) => ({ athleteId, results: read.filter((row) => row.total === total).map(sourceOf) })) }],
  });
  const reweighed = (row: typeof first, by: number) => ({ ...row, bodyWeight: row.bodyWeight + by });
  const cases = [
    { reads: [[first], [reweighed(first, 1), heavier]], leftover: 0 },
    { reads: [[first, heavier], [reweighed(first, 1), reweighed(heavier, 1)]], leftover: 0 },
    { reads: [[first, reweighed(first, 1)], [reweighed(first, 2), heavier]], leftover: 2 },
  ];
  for (const { reads, leftover } of cases) for (const reversed of [false, true]) {
    const t = await backend();
    await t.mutation(internal.ingest.upsertLifters, { sightings: [sighting('10'), sighting('20')] });
    for (const read of [...reads, itemAt(reads, 1)]) {
      await t.mutation(internal.ingest.upsertLiftingResults, { rows: reversed ? [...read].reverse() : read });
      await relink(t, read);
    }
    const stored = await t.run(async (ctx) => (await ctx.db.query('lifting_results').collect()).map((row) => [row.identityConflict, row.total, row.lifterId ?? 'none']));
    expect(stored.filter(([conflict]) => conflict === 'unmatched')).toHaveLength(leftover);
    expect(stored.filter(([conflict]) => conflict !== 'unmatched').sort()).toEqual([['collision', 143, '10'], ['collision', 251, '20']]);
    await runAllJobsInScheduledOrder(t, 100);
    expect(JSON.parse((await t.query(api.reference.nationalRankings, ranking)).json ?? 'null')).toEqual([{ name, total: 251, rank: 1 }, { name, total: 143, rank: 2 }]);
  }
});

it('gives a pair that left the table no place, no link and no share of the meet figures', async () => {
  const t = await backend();
  const others = [150, 145, 144].map((total, i) => ({ ...first, name: `Other ${i}`, snatchBest: total - 80, total }));
  const sync = () => t.action(internal.scrapers.sport80.run, { only: ['910001'], years: [2026] });
  await t.mutation(internal.ingest.upsertLifters, { sightings: [sighting('10'), sighting('20')] });
  mockMeet([first, heavier, ...others]);
  await sync();
  mockMeet([{ ...heavier, name: 'Avery Vale Sr' }, { ...first, name: 'Avery Vale Jr' }, ...others]);
  await sync();
  await expect(t.action(internal.unresolvedResults.health, {})).rejects.toThrow('Riverbend Open (event 910001), 2 unresolved');
  await t.mutation(internal.ingest.linkLifterResults, { names: [{ nameKey: 'avery vale', histories: [{ athleteId: '10', results: [sourceOf(first)] }, { athleteId: '20', results: [sourceOf(heavier)] }] }] });
  await runAllJobsInScheduledOrder(t, 100);
  expect(JSON.parse((await t.query(api.reference.nationalRankings, ranking)).json ?? 'null').map((row: { total: number }) => row.total)).toEqual([251, 150, 145, 144, 143]);
  expect(await t.query(api.results.groupMedals, { meets: [meet], members: ['Other 1'], pass })).toEqual([{ year: '2026', gold: 0, silver: 0, bronze: 1 }]);
  expect(await t.query(api.results.meetSummaries, { meets: [meet], pass })).toMatchObject([{ athletes: 5 }]);
  expect(JSON.parse((await t.query(api.meets.attendance, { meets: [meet] })).json)).toMatchObject([{ lifters: 5 }]);
  expect(JSON.parse((await t.query(api.results.byMeet, { meet, pass })).json ?? 'null')).toHaveLength(5);
  expect(await t.query(api.results.athlete, { name, pass })).toEqual(await t.query(api.results.athlete, { name: 'Never Stored', pass }));
  expect(await t.run(async (ctx) => (await ctx.db.query('lifting_results').collect()).filter((row) => row.identityConflict === 'unmatched').length)).toBe(2);
});

it('stores an unresolved pair once when the meet is retitled, and still marks a sibling the new title lacks', async () => {
  const t = await backend();
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [first, heavier] });
  const retitled = [first, corrected].map((row) => ({ ...row, meet: 'Riverbend Classic' }));
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: retitled });
  await t.mutation(internal.ingest.pruneEventResults, { eventId: first.eventId, keep: retitled.map(({ meet, name, age, date }) => ({ meet, name, age, date })) });
  const stored = await t.run(async (ctx) => (await ctx.db.query('lifting_results').collect()).map((row) => [row.meet, row.total, row.identityConflict]));
  expect(stored.sort()).toEqual([['Riverbend Classic', 143, 'collision'], ['Riverbend Classic', 146, 'collision'], [meet, 251, 'unmatched']]);
});

it('answers the one lifter, not a choice, while results of their name wait for a match and after their meet drops them', async () => {
  const t = await backend();
  await t.mutation(internal.ingest.upsertLifters, { sightings: [sighting('10')] });
  const prior = { ...first, eventId: '900000', meet: 'Earlier Open', date: '2026-02-13' };
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [prior, first, heavier] });
  await t.mutation(internal.ingest.linkLifterResults, { names: [{ nameKey: 'avery vale', histories: [{ athleteId: '10', results: [sourceOf(prior)] }] }] });
  const answer = () => t.query(api.results.athlete, { name, pass });
  const recent = async () => JSON.parse((await t.query(api.results.recent, { names: [name], cutoffDate: '2026-01-01', pass })).json).map((row: { meet: string }) => row.meet);
  expect(await answer()).toMatchObject({ kind: 'results', lifter: { id: '10' } });
  expect(await recent()).toEqual([prior.meet]);
  await t.run((ctx) => ctx.db.insert('meets', storedMeet(first)));
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [first, heavier, { ...first, name: 'Zoe Last' }] });
  const saved = JSON.parse((await t.query(api.meets.packageForMeet, { meet, historyCutoffDate: '2024-10-15', pass })).json ?? 'null');
  expect(saved.meet_results.map((row: { name: string }) => row.name)).toEqual(['Zoe Last']);
  await t.mutation(internal.ingest.pruneEventResults, { eventId: first.eventId, keep: [{ meet, name: 'Zoe Last', age, date: first.date }] });
  expect(await answer()).toMatchObject({ kind: 'results', lifter: { id: '10' } });
});

it('stores a correction from a table that never reads whole once someone allows it', async () => {
  const t = await backend();
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [first] });
  mockMeet([corrected, { ...first, name: '' }, ...['A', 'B', 'C', 'D', 'E'].map((name) => ({ ...first, name }))]);
  const sync = (allowShrink: boolean) => t.action(internal.scrapers.sport80.run, { only: ['910001'], years: [2026], allowShrink });
  const total = async () => JSON.parse((await t.query(api.results.byNames, { names: [name], pass })).json).map((row: { total: number }) => row.total);
  await expect(sync(false)).rejects.toThrow('1 results held back');
  expect(await total()).toEqual([143]);
  await sync(true).catch(() => undefined);
  expect(await total()).toEqual([146]);
});

it('moves the link when a lone row becomes a namesake, and keeps a correction the history lists a night late', async () => {
  for (const { own, ownLater, theirs, linked } of [
    { own: [first], ownLater: [first], theirs: [heavier], linked: ['20', '20'] },
    { own: [first], ownLater: [heavier], theirs: [], linked: ['none', '10'] },
  ]) {
    const t = await backend();
    await t.mutation(internal.ingest.upsertLifters, { sightings: [sighting('10'), sighting('20')] });
    const relink = (ten: typeof first[], twenty: typeof first[]) => t.mutation(internal.ingest.linkLifterResults, {
      names: [{ nameKey: 'avery vale', histories: [{ athleteId: '10', results: ten.map(sourceOf) }, { athleteId: '20', results: twenty.map(sourceOf) }] }],
    });
    const queued = () => t.run(async (ctx) => (await ctx.db.query('lifter_relinks').collect()).length);
    const lifters = () => t.run(async (ctx) => (await ctx.db.query('lifting_results').collect()).map((row) => row.lifterId ?? 'none'));
    await t.mutation(internal.ingest.upsertLiftingResults, { rows: [first] });
    await relink([first], []);
    expect(await queued()).toBe(0);
    await t.mutation(internal.ingest.upsertLiftingResults, { rows: [heavier] });
    expect(await queued()).toBe(1);
    await relink(own, theirs);
    expect(await lifters()).toEqual([linked[0]]);
    expect(await queued()).toBe(linked[0] === 'none' ? 1 : 0);
    await relink(ownLater, theirs);
    expect(await lifters()).toEqual([linked[1]]);
    expect(await queued()).toBe(0);
  }
});

it('relinks a corrected row whichever way its lifter was found, and one no lifter held before', async () => {
  const links = (t: Awaited<ReturnType<typeof backend>>) => t.run(async (ctx) => (await ctx.db.query('lifting_results').collect()).map((row) => row.lifterId ?? 'none'));
  const men = { ...first, age: "Open Men's 63kg" };
  for (const { before, linked, after } of [
    { before: [[men], [men]], linked: ['10'], after: ['20'] },
    { before: [[], []], linked: ['none'], after: ['20'] },
  ]) {
    const t = await backend();
    await t.mutation(internal.ingest.upsertLifters, { sightings: [{ ...sighting('10'), gender: 'Men' }, { ...sighting('20'), gender: 'Women' }] });
    const relink = (histories: typeof first[][]) => t.mutation(internal.ingest.linkLifterResults, {
      names: [{ nameKey: 'avery vale', histories: histories.map((results, i) => ({ athleteId: `${i + 1}0`, results: results.map(sourceOf) })) }],
    });
    await t.mutation(internal.ingest.upsertLiftingResults, { rows: [men] });
    await relink(before);
    expect(await links(t)).toEqual(linked);
    const correction = { ...men, snatchBest: 64, total: 144 };
    await t.mutation(internal.ingest.upsertLiftingResults, { rows: [correction] });
    expect(await t.run(async (ctx) => (await ctx.db.query('lifter_relinks').collect()).map((row) => row.nameKey))).toEqual(['avery vale']);
    await relink([[], [correction]]);
    expect(await links(t)).toEqual(after);
  }
});

it('starts a ranking over when its division changes between pages, and keeps the last complete one if that happens again', async () => {
  const t = await backend();
  const division = { federation: 'USAW', ageCategory: age };
  const last = { ...first, name: 'Zoe Last', date: '2026-09-13', snatchBest: 65, total: 145 };
  const names = Array.from({ length: 999 }, (_, i) => `Name ${String(i).padStart(3, '0')}`);
  await t.run(async (ctx) => {
    for (const name of names) await ctx.db.insert('lifting_results', { ...first, name, snatchBest: 60, total: 140 });
  });
  const early = { ...first, date: '2026-09-11' };
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [early, last] });
  await t.action(internal.views.buildNat, division);
  const before = await t.query(api.reference.nationalRankings, ranking);
  const buildWhileChanged = (changedAtPage: number[], total: number) => {
    let pages = 0;
    return withActionSteps(async (step) => {
      if (step.name !== 'views:natPage' || !changedAtPage.includes(++pages)) return;
      const shift = pages;
      await t.mutation(internal.ingest.upsertLiftingResults, { rows: [{ ...corrected, date: early.date }, { ...last, snatchBest: total - 80 + shift, total: total + shift }] });
    }, () => t.action(internal.views.buildNat, division));
  };
  await expect(buildWhileChanged([2, 4], 150)).rejects.toThrow('Results changed');
  expect(await t.query(api.reference.nationalRankings, ranking)).toEqual(before);
  await buildWhileChanged([2], 140);
  await runAllJobsInScheduledOrder(t, 100);
  const after = await t.query(api.reference.nationalRankings, { ...ranking, ifNoneMatch: before.etag });
  expect(JSON.parse(after.json ?? 'null')).toEqual([{ name, total: 146, rank: 1 }, { name: 'Zoe Last', total: 142, rank: 2 }, ...names.map((name) => ({ name, total: 140, rank: 3 }))]);
});

it('recovers row 201 and a correction during a rebuild, then serves the exact source set and the new ranks', async () => {
  const t = await backend();
  mockMeet([corrected, ...filler.map((name) => ({ ...first, name, snatchBest: 65, total: 145 })), { ...first, name: 'Zoe Last', snatchBest: 70, total: 150 }]);
  const sync = () => t.action(internal.scrapers.sport80.run, { only: ['910001'], years: [2026] });
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [first, { ...first, name: 'Withdrawn' }] });
  await t.action(internal.views.rebuildAll, {});
  await runAllJobsInScheduledOrder(t, 100);
  const before = await t.query(api.reference.nationalRankings, ranking);
  expect(JSON.parse(before.json ?? 'null')).toEqual([{ name, total: 143, rank: 1 }, { name: 'Withdrawn', total: 143, rank: 1 }]);
  const division = { federation: 'USAW', ageCategory: age };
  const delayed = await t.action(internal.views.computeNat, division);
  advanceClock(1000);
  await t.action(internal.views.rebuildAll, {});
  const stop = interruptBeforeSteps([{ before: 'ingest:upsertLiftingResults', occurrence: 1, what: 'stop' }], async (_, step) => { throw injectedFailure(step); });
  await expect(withActionSteps(stop, sync)).rejects.toThrow('injected failure');
  const names = () => t.run(async (ctx) => (await ctx.db.query('lifting_results').collect()).map((row) => row.name).sort());
  expect(await names()).toEqual([name, ...filler, 'Withdrawn']);
  expect(JSON.parse((await t.query(api.results.byNames, { names: [name], pass })).json)).toMatchObject([{ name, total: 146 }]);
  let resumed: Awaited<ReturnType<typeof sync>>['outcomes'] | undefined;
  await withActionSteps(async (step) => {
    if (step.name !== 'views:storeNat' || resumed) return;
    advanceClock(1000);
    resumed = (await sync()).outcomes;
  }, () => runAllJobsInScheduledOrder(t, 100));
  expect(resumed).toMatchObject([{ inserted: 1, unchanged: 200, updated: 0, deleted: 1 }]);
  expect(await names()).toEqual([name, ...filler, 'Zoe Last']);
  await t.mutation(internal.views.storeNat, { ...division, ...delayed, count: 2 });
  const expected = [{ name: 'Zoe Last', total: 150, rank: 1 }, { name, total: 146, rank: 2 }, ...filler.map((name) => ({ name, total: 145, rank: 3 }))];
  for (const rebuild of [false, true]) {
    if (rebuild) {
      advanceClock(1000);
      await t.action(internal.views.rebuildAll, {});
      await runAllJobsInScheduledOrder(t, 100);
    }
    expect((await storedViews(t)).get(natKey('USAW', age))?.fresh).toBe(true);
    const answer = await t.query(api.reference.nationalRankings, { ...ranking, ifNoneMatch: before.etag });
    expect(JSON.parse(answer.json ?? 'null')).toEqual(expected);
    const annual = await t.query(api.reference.nationalRankingsByYear, { ...ranking, year: '2026' });
    expect(JSON.parse(annual.json ?? 'null')).toEqual(expected.map((row) => ({ ...row, date: '2026-09-12' })));
    const results = await t.query(api.results.byMeet, { meet, pass });
    const labels = [{ name, total: 146 }, ...filler.map((name) => ({ name, total: 145 })), { name: 'Zoe Last', total: 150 }];
    expect(JSON.parse(results.json ?? 'null')).toMatchObject(labels);
    for (const batch of chunks(labels, MAX_NAME_LIST_LEN)) {
      const histories = await t.query(api.results.byNames, { names: batch.map((row) => row.name), pass });
      expect(JSON.parse(histories.json)).toMatchObject(batch);
    }
    expect((await t.query(api.results.byNames, { names: ['Withdrawn'], pass })).json).toBe('[]');
  }
  expect((await sync()).outcomes).toMatchObject([{ inserted: 0, updated: 0, deleted: 0, unchanged: 201 }]);
  expect(await t.query(internal.views.refreshHealth, {})).toMatchObject({ oldestHintAt: null, rebuildFailures: 0 });
});

it('takes a match made by hand, keeps it through every later read and relink, and asks again once the result changes', async () => {
  for (const federation of ['USAW', 'USAMW']) {
    const t = await backend();
    const rows = [first, heavier].map((row) => ({ ...row, federation }));
    await t.mutation(internal.ingest.upsertLifters, { sightings: [sighting('10'), sighting('20')] });
    const relink = () => t.mutation(internal.ingest.linkLifterResults, { names: [{ nameKey: 'avery vale', histories: ['10', '20'].map((athleteId) => ({ athleteId, results: [] })) }] });
    const store = (next: typeof rows) => t.mutation(internal.ingest.upsertLiftingResults, { rows: next });
    const health = () => t.action(internal.unresolvedResults.health, {});
    const evidence = () => t.query(internal.unresolvedResults.ofEvent, { eventId: first.eventId });
    const links = () => t.run(async (ctx) => (await ctx.db.query('lifting_results').collect()).sort((a, b) => (a.total ?? 0) - (b.total ?? 0)).map((row) => [row.total, row.lifterMatch ?? 'none', row.lifterId ?? 'none']));
    await store(rows);
    await relink();
    await expect(health()).rejects.toThrow('2 result(s) of 1 meet(s)');
    const [light, heavy] = (await evidence()).sort((a, b) => (a.total ?? 0) - (b.total ?? 0));
    expect(light).toMatchObject({ state: 'undecided', bodyWeight: 58.2, total: 143, candidates: [{ athleteId: '10', fitsDivision: true, results: 0 }, { athleteId: '20' }] });
    await expect(t.mutation(internal.unresolvedResults.match, { resultId: light!.resultId, to: '30' })).rejects.toThrow('pass 10, 20, "name", "undecided"');
    await expect(t.mutation(internal.unresolvedResults.remove, { resultId: light!.resultId })).rejects.toThrow('still lists');
    await t.mutation(internal.unresolvedResults.match, { resultId: light!.resultId, to: '10' });
    await t.mutation(internal.unresolvedResults.match, { resultId: heavy!.resultId, to: 'name' });
    const decided = [[143, 'manual', '10'], [251, 'manual', 'none']];
    expect(await links()).toEqual(decided);
    expect(await health()).toEqual({ unresolved: 0 });
    for (const read of [rows, [...rows].reverse()]) {
      expect(await store(read)).toMatchObject({ unchanged: 2, ambiguous: 0 });
      await relink();
      expect(await links()).toEqual(decided);
    }
    expect((await evidence()).map((row) => row.state).sort()).toEqual(['matched to 10', 'matched to name']);
    expect(JSON.parse((await t.query(api.results.byNames, { names: [name], pass })).json)).toMatchObject([{ total: 143, lifter_id: '10' }, { total: 251, matched_to_name: true }]);
    if (federation === 'USAW') {
      await runAllJobsInScheduledOrder(t, 100);
      expect(JSON.parse((await t.query(api.reference.nationalRankings, ranking)).json ?? 'null').map((row: { total: number }) => row.total)).toEqual([251, 143]);
    }
    await t.mutation(internal.unresolvedResults.match, { resultId: heavy!.resultId, to: 'undecided' });
    expect(await links()).toEqual([[143, 'manual', '10'], [251, 'none', 'none']]);
    await t.mutation(internal.unresolvedResults.match, { resultId: heavy!.resultId, to: '20' });
    expect(await store([{ ...corrected, federation }, itemAt(rows, 1)])).toMatchObject({ updated: 2, ambiguous: 1 });
    expect(await links()).toEqual([[146, 'none', 'none'], [251, 'manual', '20']]);
    await expect(health()).rejects.toThrow('1 result(s) of 1 meet(s)');
  }
});

it('asks again about a hand match when its namesake leaves in the same read that changes it', async () => {
  const t = await backend();
  await t.mutation(internal.ingest.upsertLifters, { sightings: [sighting('10'), sighting('20')] });
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [first, heavier] });
  const stored = () => t.run(async (ctx) => (await ctx.db.query('lifting_results').collect()).map((row) => [row.total, row.lifterId ?? 'none', row.lifterMatch ?? 'none', row.identityConflict ?? 'none']));
  for (const row of await t.query(internal.unresolvedResults.ofEvent, { eventId: first.eventId })) await t.mutation(internal.unresolvedResults.match, { resultId: row.resultId, to: row.total === 143 ? '10' : '20' });
  await t.run(async (ctx) => {
    for (const row of await ctx.db.query('lifting_results').collect()) if (row.total === 251) await ctx.db.delete(row._id);
  });
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [first] });
  expect(await stored()).toEqual([[143, '10', 'manual', 'none']]);
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [{ ...first, bodyWeight: 58.4 }] });
  expect(await stored()).toEqual([[143, 'none', 'none', 'reopened']]);
  expect(await t.query(internal.lifters.queuedRelinks, {})).toEqual(['avery vale']);
});

const linksOf = (t: Awaited<ReturnType<typeof backend>>) => t.run(async (ctx) => (await ctx.db.query('lifting_results').collect()).map((row) => [row.meet, row.total, row.lifterId ?? row.soleLifterId ?? row.lifterMatch ?? 'none']));

async function matchedAlone() {
  const t = await backend();
  const prior = { ...first, eventId: '900000', meet: 'Earlier Open', date: '2026-02-13' };
  await t.mutation(internal.ingest.upsertLifters, { sightings: [sighting('10')] });
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [prior, first, heavier] });
  const relink = () => t.mutation(internal.ingest.linkLifterResults, linkedTo('10', [prior]));
  await relink();
  for (const row of await t.query(internal.unresolvedResults.ofEvent, { eventId: first.eventId })) if (row.total === 251) await t.mutation(internal.unresolvedResults.match, { resultId: row.resultId, to: 'name' });
  await t.run(async (ctx) => {
    for (const row of await ctx.db.query('lifting_results').collect()) if (row.eventId === first.eventId && row.total === 143) await ctx.db.delete(row._id);
  });
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [heavier] });
  await relink();
  expect(await linksOf(t)).toEqual([['Earlier Open', 143, '10'], [meet, 251, 'manual']]);
  const asked = async () => (await t.query(internal.unresolvedResults.ofEvent, { eventId: first.eventId })).filter((row) => row.state === 'undecided');
  return { t, relink, asked };
}

it('asks a person again, through every later read, once a result matched by hand and alone under its name is corrected or taken back', async () => {
  const { t, relink, asked } = await matchedAlone();
  const revised = { ...heavier, bodyWeight: 60.4 };
  const waiting = async (row: typeof heavier) => {
    for (let read = 0; read < 2; read += 1) {
      await t.mutation(internal.ingest.upsertLiftingResults, { rows: [row] });
      await relink();
      expect(await linksOf(t)).toEqual([['Earlier Open', 143, '10'], [meet, row.total, 'none']]);
      await expect(t.action(internal.unresolvedResults.health, {})).rejects.toThrow('1 result(s) of 1 meet(s)');
    }
    return itemAt(await asked(), 0).resultId;
  };
  await t.mutation(internal.unresolvedResults.match, { resultId: await waiting(revised), to: 'name' });
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [revised] });
  expect(await t.action(internal.unresolvedResults.health, {})).toEqual({ unresolved: 0 });
  const [decided] = await t.query(internal.unresolvedResults.ofEvent, { eventId: first.eventId });
  await t.mutation(internal.unresolvedResults.match, { resultId: decided!.resultId, to: 'undecided' });
  const again = await waiting(revised);
  expect(await waiting({ ...revised, cjBest: 141, total: 252 })).toBe(again);
  await t.mutation(internal.unresolvedResults.match, { resultId: again, to: '10' });
  expect(await linksOf(t)).toEqual([['Earlier Open', 143, '10'], [meet, 252, '10']]);
});

it('asks a person again when the meet or division of a result matched by hand is retitled, however often, and leaves the name\'s settled results alone', async () => {
  const { t, relink, asked } = await matchedAlone();
  const junior = { ...first, age: "Junior Women's 63kg" };
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [junior] });
  await t.mutation(internal.ingest.linkLifterResults, linkedTo('10', [{ ...first, eventId: '900000', meet: 'Earlier Open', date: '2026-02-13' }, junior]));
  let title = '';
  for (const change of [{ meet: 'Riverbend Classic' }, { meet: 'Riverbend Cup' }, { meet: 'Riverbend Cup', age: "Open Women's 69kg", cjBest: 141, total: 252 }]) {
    title = change.meet;
    const rows = [{ ...heavier, ...change }, junior];
    await t.mutation(internal.ingest.upsertLiftingResults, { rows });
    await relink();
    await t.mutation(internal.ingest.pruneEventResults, { eventId: first.eventId, keep: rows.map(({ meet, name, age, date }) => ({ meet, name, age, date })) });
    await t.mutation(internal.ingest.linkLifterResults, linkedTo('10', [{ ...first, eventId: '900000', meet: 'Earlier Open', date: '2026-02-13' }, junior]));
    expect(await asked()).toMatchObject([{ meet: title, state: 'undecided' }]);
    expect((await linksOf(t)).filter(([, total]) => total === 143)).toEqual([['Earlier Open', 143, '10'], [meet, 143, '10']]);
  }
});

type Read = typeof first[];
const altered = { ...heavier, bodyWeight: 60.4 };
const moved = { ...heavier, age: "Open Women's 69kg" };
const zoe = { ...first, name: 'Zoe Last' };
const sourceChanges: [string, Read[][], { undecided?: boolean }][] = [
  ['its twin leaves in the read that corrects it', [[[altered, zoe]]], {}],
  ['its twin leaves after the read that corrects it', [[[first, altered, zoe]], [[altered, zoe]]], {}],
  ['it moves to another division beside its twin', [[[first, moved, zoe]]], {}],
  ['its twin is stored a batch before its new division', [[[first, zoe], [moved]]], {}],
  ['its new division is stored a batch before its twin', [[[moved], [first, zoe]]], {}],
  ['it is corrected, leaves the table and returns', [[[first, altered, zoe]], [[zoe]], [[altered, zoe]]], {}],
  ['it leaves the table and returns', [[[first, zoe]], [[first, heavier, zoe]], [[heavier, zoe]]], {}],
  ['its match is taken back and its twin leaves', [[[heavier, zoe]]], { undecided: true }],
];

const keepOf = (rows: Read) => rows.map(({ meet, name, age, date }) => ({ meet, name, age, date }));

async function oneKnownLifter(federation: string) {
  const t = await backend();
  const from = (rows: Read) => rows.map((row) => ({ ...row, federation }));
  const relink = () => t.mutation(internal.ingest.linkLifterResults, linkedTo('10', [first]));
  const evidence = () => t.query(internal.unresolvedResults.ofEvent, { eventId: first.eventId });
  const read = async (batches: Read[]) => {
    for (const rows of batches) await t.mutation(internal.ingest.upsertLiftingResults, { rows: from(rows) });
    if (federation === 'USAW') await t.mutation(internal.ingest.pruneEventResults, { eventId: first.eventId, keep: keepOf(batches.flat()), allowShrink: true });
    await relink();
  };
  await t.mutation(internal.ingest.upsertLifters, { sightings: [sighting('10')] });
  return { t, from, relink, evidence, read };
}

it.each(sourceChanges.flatMap(([label, reads, options]) => ['USAW', 'USAMW'].map((federation) => ({ label, reads, options, federation }))))(
  'never credits the one known lifter with a result matched to someone else when $label ($federation)',
  async ({ reads, options, federation }) => {
    const { t, from, relink, evidence, read } = await oneKnownLifter(federation);
    await t.mutation(internal.ingest.upsertLiftingResults, { rows: from([first, heavier, zoe]) });
    await relink();
    for (const row of await evidence()) await t.mutation(internal.unresolvedResults.match, { resultId: row.resultId, to: row.total === 251 ? 'name' : '10' });
    if (options.undecided) for (const row of await evidence()) if (row.total === 251) await t.mutation(internal.unresolvedResults.match, { resultId: row.resultId, to: 'undecided' });
    for (const batches of reads) await read(batches);
    for (const row of await evidence()) if (row.state === 'left the table') await t.mutation(internal.unresolvedResults.remove, { resultId: row.resultId });
    await relink();
    expect((await linksOf(t)).filter(([, total]) => total === 251)).toEqual([[meet, 251, 'none']]);
    expect((await evidence()).filter((row) => row.total === 251)).toMatchObject([{ state: 'undecided' }]);
    await expect(t.action(internal.unresolvedResults.health, {})).rejects.toThrow('1 result(s) of 1 meet(s)');
  },
);

it('keeps a match made by hand when copies of its row merge, whichever is older', async () => {
  const day = '2026-09-14';
  for (const decidedFirst of [true, false]) {
    for (const copy of [{}, { lifterId: '10', lifterMatch: 'history' as const }]) {
      for (const merge of ['upsert', 'dedupe'] as const) {
        const t = await backend();
        const rows = [{ ...first, nameKey: 'avery vale', lifterMatch: 'manual' as const }, { ...first, date: day, nameKey: 'avery vale', ...copy }];
        await t.run(async (ctx) => { for (const row of decidedFirst ? rows : [...rows].reverse()) await ctx.db.insert('lifting_results', row); });
        if (merge === 'upsert') await t.mutation(internal.ingest.upsertLiftingResults, { rows: [first] });
        else await t.mutation(internal.migrations.dedupeLiftingResults, {});
        const left = await t.run(async (ctx) => (await ctx.db.query('lifting_results').collect()).filter((row) => row.lifterMatch === 'manual').map((row) => row.lifterId ?? 'name'));
        expect(left).toEqual(['name']);
      }
    }
  }
});

it('asks a person about a USA Masters result once its name is known to be shared, and lets them correct one linked before', async () => {
  const t = await backend();
  const masters = (eventId: string, total: number) => ({ ...first, eventId, meet: `Masters ${eventId}`, total, federation: 'USAMW' });
  await t.mutation(internal.ingest.upsertLifters, { sightings: [sighting('10')] });
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [masters('m1', 143), masters('m2', 144)] });
  const relink = () => t.mutation(internal.ingest.linkLifterResults, linkedTo('10', []));
  await relink();
  expect(await linksOf(t)).toEqual([['Masters m1', 143, '10'], ['Masters m2', 144, '10']]);
  const wrong = await t.run(async (ctx) => (await ctx.db.query('lifting_results').collect()).find((row) => row.total === 144)!._id);
  await t.mutation(internal.unresolvedResults.match, { resultId: wrong, to: 'name' });
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [masters('m3', 145)] });
  for (let night = 0; night < 2; night += 1) {
    await relink();
    expect(await linksOf(t)).toEqual([['Masters m1', 143, '10'], ['Masters m2', 144, 'manual'], ['Masters m3', 145, 'none']]);
  }
  const [asked] = await t.query(internal.unresolvedResults.ofEvent, { eventId: 'm3' });
  expect(asked).toMatchObject({ state: 'undecided', total: 145 });
  await t.mutation(internal.unresolvedResults.match, { resultId: asked!.resultId, to: '10' });
  expect(await t.action(internal.unresolvedResults.health, {})).toEqual({ unresolved: 0 });
});

it('treats a name as shared while the result a person said so about waits for them again', async () => {
  for (const change of ['corrected', 'taken back', 'dropped']) {
    const t = await matchedToAnother();
    const plain = { ...first, eventId: '910009', meet: 'Lakeside Open', date: '2026-10-01', snatchBest: 140, total: 220 };
    const masters = { ...first, eventId: 'm1', meet: 'Masters Open', date: '2026-10-02', total: 145, federation: 'USAMW' };
    if (change === 'corrected') await t.mutation(internal.ingest.upsertLiftingResults, { rows: [first, altered] });
    if (change === 'dropped') await t.mutation(internal.ingest.pruneEventResults, { eventId: first.eventId, keep: [{ meet, name: zoe.name, age, date: first.date }], allowShrink: true });
    if (change === 'taken back') {
      const decided = (await t.query(internal.unresolvedResults.ofEvent, { eventId: first.eventId })).find((row) => row.total === 251);
      await t.mutation(internal.unresolvedResults.match, { resultId: decided!.resultId, to: 'undecided' });
    }
    await t.mutation(internal.ingest.upsertLiftingResults, { rows: [plain, masters] });
    await t.mutation(internal.ingest.linkLifterResults, linkedTo('10', [first]));
    expect((await linksOf(t)).filter(([, total]) => total === 220 || total === 145)).toEqual([['Lakeside Open', 220, 'none'], ['Masters Open', 145, 'none']]);
    expect(await t.query(internal.unresolvedResults.ofEvent, { eventId: 'm1' })).toMatchObject([{ state: 'undecided', total: 145 }]);
  }
});

it('does not take a name for shared when every result a person matched is the known lifter\'s', async () => {
  const changes: Record<string, Read> = { dropped: [first], corrected: [first, altered], 'in a new division': [first, heavier, { ...first, age: "Junior Women's 63kg", total: 150 }] };
  for (const rows of Object.values(changes)) {
    const t = await backend();
    const prior = { ...first, eventId: '900000', meet: 'Earlier Open', date: '2026-02-13' };
    const plain = { ...first, eventId: '910009', meet: 'Lakeside Open', date: '2026-10-01', total: 145 };
    const relink = () => t.mutation(internal.ingest.linkLifterResults, linkedTo('10', [prior]));
    await t.mutation(internal.ingest.upsertLifters, { sightings: [sighting('10')] });
    await t.mutation(internal.ingest.upsertLiftingResults, { rows: [prior, plain, first, heavier] });
    await relink();
    for (const row of await t.query(internal.unresolvedResults.ofEvent, { eventId: first.eventId })) await t.mutation(internal.unresolvedResults.match, { resultId: row.resultId, to: '10' });
    await t.mutation(internal.ingest.upsertLiftingResults, { rows });
    await t.mutation(internal.ingest.pruneEventResults, { eventId: first.eventId, keep: rows.map(({ meet, name, age, date }) => ({ meet, name, age, date })) });
    await t.mutation(internal.ingest.upsertLiftingResults, { rows: [{ ...first, eventId: 'm1', meet: 'Masters Open', date: '2026-10-02', total: 160, federation: 'USAMW' }] });
    await relink();
    expect((await linksOf(t)).filter(([title]) => title !== meet)).toEqual([['Earlier Open', 143, '10'], ['Lakeside Open', 145, '10'], ['Masters Open', 160, '10']]);
  }
});

it('stores the rest of a partial table that repeats a row stored twice, and merges the copies once it reads whole', async () => {
  const t = await backend();
  await t.run(async (ctx) => { for (const date of [first.date, '2026-09-14']) await ctx.db.insert('lifting_results', { ...first, date, nameKey: 'avery vale' }); });
  const rows = [first, zoe];
  expect(await t.mutation(internal.ingest.upsertLiftingResults, { rows, incomplete: true })).toMatchObject({ inserted: 1, refused: 0, duplicates: 0 });
  expect(await t.mutation(internal.ingest.upsertLiftingResults, { rows })).toMatchObject({ duplicates: 1, refused: 0 });
});

it('finds the year of a meet\'s club stats from the results its source still lists', async () => {
  const t = await backend();
  await t.run(async (ctx) => {
    await ctx.db.insert('lifting_results', { ...first, nameKey: 'avery vale' });
    await ctx.db.insert('lifting_results', { ...heavier, date: '2027-01-02', nameKey: 'avery vale', identityConflict: 'unmatched' });
  });
  await enter(t, [{ meet, name, memberId: '5', club: 'Fixture' }]);
  expect(await clubStatsAt(t, meet, 'Fixture')).toMatchObject({ athlete_results: [{ name }] });
});

it('keeps matches made by hand when only the date of their event moves', async () => {
  const t = await matchedToAnother();
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [first, heavier].map((row) => ({ ...row, date: '2026-09-13' })) });
  expect(await t.run(async (ctx) => (await ctx.db.query('lifting_results').collect()).map((row) => [row.date, row.total, row.lifterId ?? row.lifterMatch]))).toEqual([['2026-09-13', 143, '10'], ['2026-09-13', 251, 'manual']]);
});

it('stores a new result beside one its source dropped, never over it, from a whole table and from a partial one', async () => {
  for (const listed of [[corrected], [heavier, corrected]]) {
    for (const incomplete of [false, true]) {
      const t = await backend();
      await t.mutation(internal.ingest.upsertLiftingResults, { rows: [first, heavier] });
      await t.mutation(internal.ingest.upsertLiftingResults, { rows: [heavier] });
      if (listed.length === 1) await t.run(async (ctx) => { for (const row of await ctx.db.query('lifting_results').collect()) if (row.total === 251) await ctx.db.delete(row._id); });
      expect(await t.mutation(internal.ingest.upsertLiftingResults, { rows: listed, incomplete })).toMatchObject({ inserted: 1, refused: 0 });
      expect(await t.mutation(internal.ingest.upsertLiftingResults, { rows: listed })).toMatchObject({ inserted: 0, updated: 0, unchanged: listed.length });
      const stored = await t.run(async (ctx) => (await ctx.db.query('lifting_results').collect()).map((row) => [row.total, row.identityConflict]));
      expect(stored.sort()).toEqual([[143, 'unmatched'], [146, 'collision'], ...listed.slice(1).map(() => [251, 'collision'])]);
    }
  }
});

it('asks a person about a dropped result that returns after they matched another of its name', async () => {
  const t = await backend();
  await t.mutation(internal.ingest.upsertLifters, { sightings: [sighting('10')] });
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [first, heavier] });
  for (const row of await t.query(internal.unresolvedResults.ofEvent, { eventId: first.eventId })) if (row.total === 251) await t.mutation(internal.unresolvedResults.match, { resultId: row.resultId, to: 'name' });
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [heavier] });
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [first] });
  for (const row of await t.query(internal.unresolvedResults.ofEvent, { eventId: first.eventId })) if (row.state === 'left the table') await t.mutation(internal.unresolvedResults.remove, { resultId: row.resultId });
  expect(await t.query(internal.unresolvedResults.ofEvent, { eventId: first.eventId })).toMatchObject([{ total: 143, state: 'undecided' }]);
});

it('drops a retitled meet and a name from the lists once only results their source dropped remain under them', async () => {
  const t = await backend();
  await t.run((ctx) => ctx.db.insert('meets', storedMeet(first)));
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [first, heavier] });
  await t.mutation(internal.views.storeResultNames, { chunks: [`${name}\n`] });
  const titles = async () => JSON.parse((await t.query(api.meets.namesPage, { source: 'results', after: null })).json).map((row: { meet: string }) => row.meet);
  const unlinked = async () => (await t.query(internal.scrapers.queries.meetDataProblems, {})).needsResultsLink.map((row) => row.name);
  expect(await titles()).toEqual([meet]);
  const moved = { ...first, name: 'Zoe Last', meet: 'Riverbend Classic' };
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [moved] });
  await t.mutation(internal.ingest.pruneEventResults, { eventId: first.eventId, keep: [{ meet: moved.meet, name: moved.name, age, date: first.date }] });
  expect(await titles()).toEqual(['Riverbend Classic']);
  expect(await t.query(internal.meetNames.meetsWithRows, { meets: ['Riverbend Classic', meet] })).toEqual(['Riverbend Classic']);
  await enter(t, [{ meet, name: 'Zoe Last', memberId: '5', club: 'Fixture' }]);
  expect(await unlinked()).toEqual([meet]);
  expect(await t.mutation(internal.views.syncResultNames, { names: [name, 'Zoe Last'] })).toEqual({ added: ['Zoe Last'], removed: [name] });
  expect(await t.query(internal.views.scanResultsPage, { cursor: null })).toMatchObject({ names: ['Zoe Last'] });
});

it('keeps the match of a listed row when a row its source dropped holds the same numbers', async () => {
  const t = await backend();
  await t.run(async (ctx) => {
    await ctx.db.insert('lifting_results', { ...first, nameKey: 'avery vale', identityConflict: 'unmatched' });
    await ctx.db.insert('lifting_results', { ...first, nameKey: 'avery vale', identityConflict: 'collision', lifterMatch: 'manual' });
  });
  expect(await t.mutation(internal.ingest.upsertLiftingResults, { rows: [first] })).toMatchObject({ unchanged: 1, updated: 0 });
  expect(await t.run(async (ctx) => (await ctx.db.query('lifting_results').collect()).map((row) => [row.identityConflict, row.lifterMatch ?? 'none']))).toEqual([['unmatched', 'none'], ['collision', 'manual']]);
});

it('removes by hand only what the source dropped, and refuses to rematch what a history settled', async () => {
  const t = await backend();
  await t.mutation(internal.ingest.upsertLifters, { sightings: [sighting('10'), sighting('20')] });
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [first, heavier] });
  await t.mutation(internal.ingest.linkLifterResults, { names: [{ nameKey: 'avery vale', histories: [{ athleteId: '10', results: [sourceOf(first)] }, { athleteId: '20', results: [] }] }] });
  const [open] = await t.query(internal.unresolvedResults.ofEvent, { eventId: first.eventId });
  expect(open).toMatchObject({ total: 251, candidates: [{ athleteId: '10', results: 1, nearest: [{ total: 143, sameValues: false }] }, { athleteId: '20', results: 0 }] });
  const settled = await t.run(async (ctx) => (await ctx.db.query('lifting_results').collect()).find((row) => row.total === 143)!._id);
  await expect(t.mutation(internal.unresolvedResults.match, { resultId: settled, to: '20' })).rejects.toThrow('already settled: Sport80 lists it for lifter 10');
  await t.mutation(internal.ingest.pruneEventResults, { eventId: first.eventId, keep: [{ meet, name: 'Zoe Last', age, date: first.date }] });
  await expect(t.mutation(internal.unresolvedResults.match, { resultId: open!.resultId, to: '20' })).rejects.toThrow('no longer lists');
  expect(await t.mutation(internal.unresolvedResults.remove, { resultId: open!.resultId })).toEqual({ deleted: 1 });
  expect(await t.action(internal.unresolvedResults.health, {})).toEqual({ unresolved: 0 });
});

it('never lets a result its source repeated from another edition count twice, and lets a person remove the copy', async () => {
  const t = await backend();
  const attempts = { snatch1: 108, snatch2: 111, cj1: 140 };
  const nearby = ['2026-08-01', '2026-08-08', '2026-08-15'].map((date, i) => ({ ...first, eventId: `92000${i}`, meet: `Nearby ${i}`, date, total: 130 + i }));
  const later = { ...heavier, ...attempts, eventId: '930000', date: '2027-09-11' };
  const copy = { ...heavier, ...attempts };
  await t.mutation(internal.ingest.upsertLifters, { sightings: [sighting('10')] });
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [...nearby, later, first, copy] });
  const asked = async (eventId: string) => (await t.query(internal.unresolvedResults.ofEvent, { eventId })).filter((row) => row.total === 251);
  expect(await asked(first.eventId)).toMatchObject([{ state: 'undecided' }]);
  await t.mutation(internal.ingest.linkLifterResults, linkedTo('10', [...nearby, later, first]));
  const [repeated] = await asked(first.eventId);
  expect(repeated).toMatchObject({ state: 'repeats Riverbend Open of 2027-09-11', candidates: [{ athleteId: '10', nearest: [{ date: later.date, sameValues: true }, { date: first.date }, {}] }] });
  for (const to of ['10', 'name']) await expect(t.mutation(internal.unresolvedResults.match, { resultId: repeated!.resultId, to })).rejects.toThrow('would count it twice');
  expect(await t.mutation(internal.unresolvedResults.remove, { resultId: repeated!.resultId })).toEqual({ deleted: 1 });
  expect(await asked(first.eventId)).toEqual([]);
  expect((await linksOf(t)).filter(([title, total]) => title === meet && total !== 251)).toEqual([[meet, 143, '10']]);
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [first, copy] });
  expect(await asked(first.eventId)).toMatchObject([{ state: 'repeats Riverbend Open of 2027-09-11' }]);
});

const attempted = { snatch1: 60, snatch2: 63, cj1: 80 };
const atLater = (year: number, total: number) => ({ ...first, ...attempted, eventId: `${year}`, meet: `Riverbend ${year}`, date: `${year}-09-11`, total });
const listedAgain = (row: typeof first) => ({ ...row, eventId: first.eventId, meet, date: first.date });

it('keeps asking about a repeated result once it is the last one of its name and division', async () => {
  for (const other of ['another repeat', 'a result of the meet']) {
    const t = await backend();
    const [next, last] = [atLater(2027, 170), atLater(2028, 190)];
    const beside = other === 'another repeat' ? listedAgain(last) : first;
    await t.mutation(internal.ingest.upsertLifters, { sightings: [sighting('10')] });
    await t.mutation(internal.ingest.upsertLiftingResults, { rows: [next, last, listedAgain(next), beside] });
    const relink = () => t.mutation(internal.ingest.linkLifterResults, linkedTo('10', [next, last]));
    await relink();
    if (other === 'a result of the meet') await t.mutation(internal.ingest.upsertLiftingResults, { rows: [listedAgain(next)] });
    const asked = () => t.query(internal.unresolvedResults.ofEvent, { eventId: first.eventId });
    await t.mutation(internal.unresolvedResults.remove, { resultId: (await asked()).find((row) => row.total === beside.total)!.resultId });
    for (let read = 0; read < 2; read += 1) {
      await relink();
      expect(await asked()).toMatchObject([{ total: 170, state: 'repeats Riverbend 2027 of 2027-09-11' }]);
      expect((await linksOf(t)).filter(([title]) => title === meet)).toEqual([[meet, 170, 'none']]);
      await t.mutation(internal.ingest.upsertLiftingResults, { rows: [listedAgain(next)] });
    }
    await t.mutation(internal.unresolvedResults.remove, { resultId: itemAt(await asked(), 0).resultId });
    expect(await asked()).toEqual([]);
  }
});

it.each([
  ['at another event within 180 days', { eventId: '920000', meet: 'Lakeside Open', date: '2026-12-01' }],
  ['in another edition under the same event', { date: '2027-09-11' }],
])('does not call a result a repeat of one with the same numbers %s', async (_label, place) => {
  const t = await backend();
  const other = { ...first, ...attempted, total: 170, ...place };
  await t.mutation(internal.ingest.upsertLifters, { sightings: [sighting('10')] });
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [other] });
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [first, listedAgain(other)] });
  await t.mutation(internal.ingest.linkLifterResults, linkedTo('10', [first, other]));
  expect((await linksOf(t)).filter(([, total]) => total === 170).map(([, , lifter]) => lifter).sort()).toEqual(['10', 'none']);
  const asked = (await t.query(internal.unresolvedResults.ofEvent, { eventId: first.eventId })).filter((row) => row.date === first.date && row.total === 170);
  expect(asked).toMatchObject([{ state: 'undecided' }]);
  expect(await t.mutation(internal.unresolvedResults.match, { resultId: itemAt(asked, 0).resultId, to: '10' })).toEqual({ matched: '10' });
});

it('shows a result matched by hand as a repeat once its original is stored, and lets a person remove it', async () => {
  const t = await backend();
  const original = atLater(2027, 170);
  await t.mutation(internal.ingest.upsertLifters, { sightings: [sighting('10')] });
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [first, listedAgain(original)] });
  await t.mutation(internal.ingest.linkLifterResults, linkedTo('10', [first]));
  const asked = async () => itemAt((await t.query(internal.unresolvedResults.ofEvent, { eventId: first.eventId })).filter((row) => row.total === 170), 0);
  const { resultId } = await asked();
  await t.mutation(internal.unresolvedResults.match, { resultId, to: '10' });
  expect(await asked()).toMatchObject({ state: 'matched to 10' });
  await expect(t.mutation(internal.unresolvedResults.remove, { resultId })).rejects.toThrow('still lists');
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [original] });
  await t.mutation(internal.ingest.linkLifterResults, linkedTo('10', [first, original]));
  expect(await asked()).toMatchObject({ state: 'matched to 10, repeats Riverbend 2027 of 2027-09-11' });
  expect(await t.mutation(internal.unresolvedResults.remove, { resultId })).toEqual({ deleted: 1 });
  expect(await linksOf(t)).toEqual([[meet, 143, '10'], ['Riverbend 2027', 170, '10']]);
});

it('leaves a stored result counting when a partial table lists its numbers beside a waiting one, until the table reads whole', async () => {
  const t = await backend();
  const junior = { ...heavier, age: "Junior Women's 63kg" };
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [heavier] });
  const flags = () => t.run(async (ctx) => (await ctx.db.query('lifting_results').collect()).filter((row) => row.age === age).map((row) => row.identityConflict ?? 'none'));
  const table = [heavier, junior, { ...first, age: junior.age }];
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: table, incomplete: true });
  expect(await flags()).toEqual(['none']);
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: table });
  expect(await flags()).toEqual(['waiting']);
});

const linkedTo = (athleteId: string, results: typeof first[]) => ({ names: [{ nameKey: 'avery vale', histories: [{ athleteId, results: results.map(sourceOf) }] }] });

async function besideWaitingNamesake() {
  const t = await backend();
  await t.mutation(internal.ingest.upsertLifters, { sightings: [sighting('10')] });
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [first, heavier] });
  await t.mutation(internal.ingest.linkLifterResults, linkedTo('10', [first]));
  return t;
}

async function matchedToAnother() {
  const t = await besideWaitingNamesake();
  const [open] = await t.query(internal.unresolvedResults.ofEvent, { eventId: first.eventId });
  await t.mutation(internal.unresolvedResults.match, { resultId: open!.resultId, to: 'name' });
  return t;
}

it('never credits a result matched to someone else to the only lifter of its name, even after its conflict clears', async () => {
  const t = await matchedToAnother();
  const moved = { ...first, age: "Junior Women's 63kg" };
  const plain = { ...first, eventId: '910009', meet: 'Lakeside Open', date: '2026-10-01', total: 144, snatchBest: 64 };
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [moved, heavier, plain] });
  for (const row of await t.query(internal.unresolvedResults.ofEvent, { eventId: first.eventId })) {
    if (row.state === 'left the table') await t.mutation(internal.unresolvedResults.remove, { resultId: row.resultId });
  }
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [moved, heavier] });
  await t.mutation(internal.ingest.linkLifterResults, linkedTo('10', [moved]));
  const stored = await t.run(async (ctx) => (await ctx.db.query('lifting_results').collect()).map((row) => [row.total, row.identityConflict ?? 'none', row.lifterId ?? 'none', row.soleLifterId ?? 'none']));
  expect(stored.sort()).toEqual([[143, 'reopened', '10', 'none'], [144, 'none', 'none', 'none'], [251, 'none', 'none', 'none']]);
});

it('keeps the known lifter\'s club, bests and member page free of a result matched to someone else', async () => {
  const t = await matchedToAnother();
  const later = { ...first, eventId: '910002', meet: 'Lakeside Open', date: '2026-10-01', snatchBest: 65, total: 145 };
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [later] });
  await t.mutation(internal.ingest.linkLifterResults, linkedTo('10', [first, later]));
  await t.run(async (ctx) => {
    await ctx.db.insert('lifter_memberships', { membership: '500010', athleteId: '10' });
    for (const row of [first, later]) await ctx.db.insert('meets', storedMeet(row));
    for (const at of [meet, later.meet]) await ctx.db.insert('athletes', { meet: at, name, memberId: '500010', age: 25, club: 'Harbor WL', wso: 'Fixture', gender: 'Women', weightClass: '63kg', entryTotal: 0, adaptive: false });
  });
  const stats = (at: string) => t.query(api.reference.clubMeetStats, { meet: at, club: 'Harbor WL', pass });
  expect(await stats(meet)).toMatchObject({ total_weight_lifted: 143, athlete_results: [{ total: 143, total_medal: 'silver' }] });
  expect(await stats(later.meet)).toMatchObject({ athlete_results: [{ total: 145, is_pr: true }] });
  const elite = async () => (await t.action(api.results.wsoElite, { wso: 'Fixture', from: '2026-01-01', to: '2026-12-31', methods: { overall: 'qpoints' }, pass })).lists.overall.women.map((row) => row.total);
  expect(await elite()).toEqual([145]);
  await t.run(async (ctx) => {
    for (const row of await ctx.db.query('lifting_results').collect()) if (row.lifterId === '10') await ctx.db.delete(row._id);
  });
  expect(await t.query(api.results.athlete, { name, membership: '500010', pass })).toMatchObject({ lifter: { id: '10' }, json: '[]' });
  expect(await elite()).toEqual([]);
});

const enter = (t: Awaited<ReturnType<typeof backend>>, rows: { meet: string; name: string; memberId: string; club: string }[]) => t.run(async (ctx) => {
  for (const row of rows) await ctx.db.insert('athletes', { ...row, age: 25, wso: 'Fixture', gender: 'Women', weightClass: '63kg', entryTotal: 0, adaptive: false });
});
const clubStatsAt = (t: Awaited<ReturnType<typeof backend>>, at: string, club: string) => t.query(api.reference.clubMeetStats, { meet: at, club, pass });

it('counts one lifter once under two spellings of their name at a meet', async () => {
  const t = await backend();
  const zoe = { ...first, name: 'Zoe Last', snatchBest: 60, total: 140 };
  const other = 'Avery Vale-Smith';
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [first, { ...first, name: other }, zoe] });
  await t.run(async (ctx) => {
    await ctx.db.insert('lifter_memberships', { membership: '500010', athleteId: '10' });
    for (const row of await ctx.db.query('lifting_results').collect()) if (row.name !== zoe.name) await ctx.db.patch(row._id, { lifterId: '10', lifterMatch: 'history' });
  });
  await t.mutation(internal.ingest.upsertLifters, { sightings: [sighting('10'), { ...sighting('10'), name: other }] });
  await enter(t, [{ meet, name, memberId: '500010', club: 'Harbor WL' }, { meet, name: other, memberId: '500010', club: 'Harbor WL' }, { meet, name: zoe.name, memberId: '500099', club: 'Lakeside WL' }]);
  expect(await clubStatsAt(t, meet, 'Harbor WL')).toMatchObject({ total_weight_lifted: 143, athlete_results: [{ total: 143, total_medal: 'gold' }] });
  expect(await clubStatsAt(t, meet, 'Lakeside WL')).toMatchObject({ athlete_results: [{ total: 140, total_medal: 'silver' }] });
});

it('counts a result matched to someone else with that person\'s other unlinked results', async () => {
  const t = await matchedToAnother();
  const juniors = { ...heavier, age: "Junior Women's 63kg" };
  const prior = { ...heavier, eventId: '900000', meet: 'Earlier Open', date: '2026-02-13', snatchBest: 130, total: 270 };
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [prior, juniors] });
  await t.run((ctx) => ctx.db.insert('lifter_memberships', { membership: '500010', athleteId: '10' }));
  await enter(t, [{ meet, name, memberId: '500010', club: 'Harbor WL' }]);
  expect(await clubStatsAt(t, meet, 'Harbor WL')).toMatchObject({ total_weight_lifted: 143, athlete_results: [{ total: 143 }] });
  await enter(t, [{ meet, name, memberId: '', club: 'Summit WL' }]);
  expect(await clubStatsAt(t, meet, 'Summit WL')).toMatchObject({ total_weight_lifted: 251, athlete_results: [{ total: 251, is_pr: false }] });
  const later = { ...heavier, eventId: '910002', meet: 'Lakeside Open', date: '2026-10-01', snatchBest: 120, total: 260 };
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [later] });
  await t.run(async (ctx) => {
    for (const row of await ctx.db.query('lifting_results').collect()) if (row.meet === prior.meet) await ctx.db.delete(row._id);
  });
  await enter(t, [{ meet: later.meet, name, memberId: '', club: 'Summit WL' }]);
  expect(await clubStatsAt(t, later.meet, 'Summit WL')).toMatchObject({ athlete_results: [{ total: 260, is_pr: true }] });
});

async function expectNoClubCredited(t: Awaited<ReturnType<typeof backend>>) {
  await enter(t, [{ meet, name, memberId: '1', club: 'Harbor WL' }, { meet, name, memberId: '2', club: 'Summit WL' }]);
  for (const club of ['Harbor WL', 'Summit WL']) expect(await clubStatsAt(t, meet, club)).toMatchObject({ total_weight_lifted: 0, athlete_results: [] });
}

it('credits no club by guess when two namesakes at a meet are entered under numbers that name no lifter', async () => {
  const t = await matchedToAnother();
  await expectNoClubCredited(t);
});

it('gives a member none of a shared name\'s unlinked results, while the name\'s matches stand and while they wait again', async () => {
  const t = await matchedToAnother();
  const plain = { ...first, eventId: '910009', meet: 'Lakeside Open', date: '2026-10-01', total: 145 };
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [plain] });
  await t.run(async (ctx) => {
    for (const row of await ctx.db.query('lifting_results').collect()) if (row.lifterId === '10') await ctx.db.delete(row._id);
    await ctx.db.insert('lifter_memberships', { membership: '500010', athleteId: '10' });
    await ctx.db.insert('meets', storedMeet(plain));
  });
  await enter(t, [{ meet: plain.meet, name, memberId: '500010', club: 'Harbor WL' }]);
  await t.mutation(internal.views.markHistoriesReady, {});
  const answers = async () => [
    await t.query(api.results.athlete, { name, membership: '500010', pass }),
    (await t.action(api.results.wsoElite, { wso: 'Fixture', from: '2026-01-01', to: '2026-12-31', methods: { overall: 'qpoints' }, pass })).lists.overall.women,
  ];
  await t.mutation(internal.ingest.linkLifterResults, linkedTo('10', []));
  expect(await answers()).toMatchObject([{ lifter: { id: '10' }, json: '[]' }, []]);
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [altered] });
  await t.mutation(internal.ingest.linkLifterResults, linkedTo('10', []));
  expect(await answers()).toMatchObject([{ lifter: { id: '10' }, json: '[]' }, []]);
});

it('gives a result to its own lifter when a namesake with the same best lifts takes the row over', async () => {
  const t = await backend();
  await t.mutation(internal.ingest.upsertLifters, { sightings: [sighting('10'), sighting('20')] });
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [first] });
  const theirs = { ...first, bodyWeight: 61.9 };
  const histories = [{ athleteId: '10', results: [sourceOf(first)] }, { athleteId: '20', results: [sourceOf(theirs)] }];
  await t.mutation(internal.ingest.linkLifterResults, { names: [{ nameKey: 'avery vale', histories }] });
  expect(await linksOf(t)).toEqual([[meet, 143, '10']]);
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [theirs] });
  const nameKeys = await t.query(internal.lifters.queuedRelinks, {});
  await t.mutation(internal.ingest.linkLifterResults, { names: nameKeys.map((nameKey) => ({ nameKey, histories })) });
  expect(await linksOf(t)).toEqual([[meet, 143, '20']]);
});

const juniorFirst = { ...first, age: "Junior Women's 63kg" };
const juniorHeavier = { ...heavier, age: "Junior Women's 63kg" };
const retitled = (rows: Read) => rows.map((row) => ({ ...row, meet: 'Riverbend Classic' }));
const juniorCorrected = { ...corrected, age: juniorFirst.age };
const juniorAltered = { ...altered, age: juniorFirst.age };

async function answeredShared(rows: Read, held: Read = [first]) {
  const { t, evidence } = await oneKnownLifter('USAW');
  const relink = (results: Read) => t.mutation(internal.ingest.linkLifterResults, linkedTo('10', results));
  const plain = { ...first, eventId: '910009', meet: 'Lakeside Open', date: '2026-10-01', snatchBest: 120, total: 260 };
  const answer = async (total?: number) => {
    for (const row of await evidence()) if (row.state === 'undecided' && row.meet === meet && (total ?? row.total) === row.total) await t.mutation(internal.unresolvedResults.match, { resultId: row.resultId, to: (row.total ?? 0) > 200 ? 'name' : '10' });
  };
  const store = async (next: Read, incomplete = false) => {
    await t.mutation(internal.ingest.upsertLiftingResults, { rows: next, incomplete });
    if (!incomplete) await t.mutation(internal.ingest.pruneEventResults, { eventId: first.eventId, keep: keepOf(next), allowShrink: true });
  };
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [plain] });
  await store([...rows, zoe]);
  await relink(held);
  const leftovers = async () => (await evidence()).filter((row) => row.state === 'left the table').map((row) => row.total);
  const removeLeftovers = async () => {
    for (const row of await evidence()) if (row.state === 'left the table') await t.mutation(internal.unresolvedResults.remove, { resultId: row.resultId });
  };
  const lakeside = async () => (await linksOf(t)).filter(([title]) => title === plain.meet).map(([, , lifter]) => lifter);
  return { t, store, answer, relink, leftovers, removeLeftovers, lakeside };
}

it('keeps the answer that a name is shared when the known lifter is corrected in the read that lists them in the answered place', async () => {
  const { store, answer, relink, leftovers, removeLeftovers, lakeside } = await answeredShared([first, heavier]);
  await answer();
  await store([first, juniorHeavier, zoe]);
  await answer();
  await removeLeftovers();
  await store([corrected, juniorCorrected, zoe]);
  await relink([corrected, juniorCorrected]);
  expect(await leftovers()).toEqual([251]);
  expect(await lakeside()).toEqual(['none']);
});

it('moves the answer that a name is shared to the new title when a person gave it between a partial read and the whole one', async () => {
  const { store, answer, relink, lakeside } = await answeredShared([first, heavier], []);
  await answer(143);
  const renamed = retitled([first, heavier, zoe]);
  await store(renamed, true);
  await answer();
  await store(renamed);
  await relink(retitled([first]));
  expect(await lakeside()).toEqual(['none']);
});

it('keeps the answer that a name is shared when the known lifter takes the answered place while their other row still waits for a late history', async () => {
  const { store, answer, relink, leftovers, removeLeftovers, lakeside } = await answeredShared([first, heavier]);
  await answer();
  await store([juniorCorrected, heavier, zoe]);
  await relink([first]);
  await removeLeftovers();
  await store([corrected, juniorCorrected, zoe]);
  await relink([corrected, juniorCorrected]);
  expect(await leftovers()).toEqual([251]);
  expect(await lakeside()).toEqual(['none']);
});

it('leaves nothing to remove when both divisions are corrected in one read and a person had answered only one', async () => {
  const { store, answer, leftovers } = await answeredShared([first, heavier]);
  await answer();
  await store([first, heavier, juniorHeavier, zoe]);
  await store([first, altered, juniorAltered, zoe]);
  expect(await leftovers()).toEqual([]);
});

it('keeps the lifter a history gave the row under its new title when the old title, matched to someone else, is pruned', async () => {
  const { t, store, answer, relink } = await answeredShared([first, heavier], []);
  await answer(143);
  const renamed = retitled([first, heavier, zoe]);
  await store(renamed, true);
  await answer();
  await relink(retitled([first, heavier]));
  await store(renamed);
  expect((await linksOf(t)).filter(([, total]) => total === 251)).toEqual([['Riverbend Classic', 251, '10']]);
});

it('leaves nothing to remove when a person listed in two divisions is corrected in one read or in two', async () => {
  for (const reads of [[[first, altered, juniorHeavier, zoe], [first, altered, juniorAltered, zoe]], [[first, altered, juniorAltered, zoe]]]) {
    const { store, answer, relink, leftovers, lakeside } = await answeredShared([first, heavier, juniorHeavier]);
    await answer();
    for (const rows of reads) {
      await store(rows);
      await answer();
    }
    await relink([first]);
    expect(await leftovers()).toEqual([]);
    expect(await lakeside()).toEqual(['none']);
  }
});

const waitingMoves: [string, Read[][]][] = [
  ['moves to another division', [[[first, heavier, zoe]], [[first, juniorHeavier, zoe]]]],
  ['moves to a new title without its twin', [[[first, heavier, zoe]], [retitled([heavier, zoe])]]],
  ['leaves with its twin and returns alone', [[[first, heavier, zoe]], [[zoe]], [[heavier, zoe]]]],
  ['is listed in two divisions', [[[first, heavier, juniorHeavier, zoe]]]],
  ['is stored in its second division first', [[[juniorHeavier, zoe], [first, heavier]]]],
  ['is stored in its second division last', [[[first, heavier], [juniorHeavier, zoe]]]],
  ['trades divisions with its twin after waiting in one alone', [[[first, heavier, zoe]], [retitled([heavier, zoe])], [retitled([first, juniorHeavier, zoe])]]],
  ['takes over the row of a result that left another division', [[[first, heavier, { ...juniorHeavier, snatchBest: 66, total: 146 }, zoe]], [[first, juniorHeavier, zoe]]]],
];

it.each(waitingMoves.flatMap(([label, reads]) => ['USAW', 'USAMW'].map((federation) => ({ label, reads, federation }))))(
  'keeps a result no one has matched waiting when it $label ($federation)',
  async ({ reads, federation }) => {
    const { t, from, relink, evidence, read } = await oneKnownLifter(federation);
    for (const batches of reads) await read(batches);
    for (const row of await evidence()) if (row.state === 'left the table' && row.total === 251) await t.mutation(internal.unresolvedResults.remove, { resultId: row.resultId });
    for (const rows of reads.at(-1) ?? []) expect(await t.mutation(internal.ingest.upsertLiftingResults, { rows: from(rows) })).toMatchObject({ inserted: 0, updated: 0 });
    await relink();
    const kept = (await linksOf(t)).filter(([, total]) => total === 251);
    expect(kept.length).toBeGreaterThan(0);
    expect(new Set(kept.map(([, , lifter]) => lifter))).toEqual(new Set(['none']));
    expect((await evidence()).filter((row) => row.total === 251)).toHaveLength(kept.length);
    await expect(t.action(internal.unresolvedResults.health, {})).rejects.toThrow('have no lifter matched');
  },
);

it('keeps a waiting result waiting when it and its twin trade divisions at the two ends of a table longer than a batch', async () => {
  const t = await backend();
  await t.mutation(internal.ingest.upsertLifters, { sightings: [sighting('10')] });
  for (const rows of [retitled([first, heavier, zoe]), [heavier, zoe]]) {
    await t.mutation(internal.ingest.upsertLiftingResults, { rows });
    await t.mutation(internal.ingest.pruneEventResults, { eventId: first.eventId, keep: keepOf(rows) });
  }
  mockMeet([first, ...filler.map((name) => ({ ...first, name })), juniorHeavier]);
  expect((await t.action(internal.scrapers.sport80.run, { only: ['910001'], years: [2026], allowShrink: true })).failed).toEqual([]);
  await t.mutation(internal.ingest.linkLifterResults, linkedTo('10', [first]));
  expect((await linksOf(t)).filter(([, total]) => total === 251)).toEqual([[meet, 251, 'none']]);
});

it('tries a corrected result again on a later night when its division had decided between two histories', async () => {
  const t = await backend();
  await t.mutation(internal.ingest.upsertLifters, { sightings: [{ ...sighting('10'), gender: 'Men' }, { ...sighting('20'), gender: 'Women' }] });
  const relink = (ten: Read, twenty: Read) => t.mutation(internal.ingest.linkLifterResults, {
    names: [{ nameKey: 'avery vale', histories: [{ athleteId: '10', results: ten.map(sourceOf) }, { athleteId: '20', results: twenty.map(sourceOf) }] }],
  });
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [first] });
  await relink([first], [first]);
  expect(await linksOf(t)).toEqual([[meet, 143, '20']]);
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [corrected] });
  await relink([first], [first]);
  expect(await linksOf(t)).toEqual([[meet, 146, 'none']]);
  expect(await t.query(internal.lifters.queuedRelinks, {})).toEqual(['avery vale']);
  await relink([first], [corrected]);
  expect(await linksOf(t)).toEqual([[meet, 146, '20']]);
  expect(await t.query(internal.lifters.queuedRelinks, {})).toEqual([]);
});

it('credits neither club while a namesake waits and both are entered under numbers that name no lifter', async () => {
  const t = await besideWaitingNamesake();
  await enter(t, [{ meet, name, memberId: '1', club: 'Harbor WL' }]);
  expect(await clubStatsAt(t, meet, 'Harbor WL')).toMatchObject({ athlete_results: [{ total: 143 }] });
  await enter(t, [{ meet, name, memberId: '2', club: 'Summit WL' }]);
  for (const club of ['Harbor WL', 'Summit WL']) expect(await clubStatsAt(t, meet, club)).toMatchObject({ total_weight_lifted: 0, athlete_results: [] });
});

it('leaves no trace of a withdrawn answer that a name is shared on the lifter\'s other results', async () => {
  for (const order of ['settled before', 'waiting', 'removed']) {
    const t = await matchedToAnother();
    const plain = { ...first, eventId: '910009', meet: 'Lakeside Open', date: '2026-10-01', snatchBest: 65, total: 145 };
    const settled = { ...first, eventId: '900000', meet: 'Earlier Open', date: '2026-02-13' };
    const relink = (held: Read) => t.mutation(internal.ingest.linkLifterResults, linkedTo('10', held));
    await t.mutation(internal.ingest.upsertLiftingResults, { rows: [corrected, heavier, plain, settled] });
    if (order !== 'waiting') await relink([corrected, settled]);
    if (order === 'removed') await t.mutation(internal.ingest.upsertLiftingResults, { rows: [corrected] });
    const wrong = (await t.query(internal.unresolvedResults.ofEvent, { eventId: first.eventId })).find((row) => row.total === 251)!.resultId;
    if (order === 'removed') await t.mutation(internal.unresolvedResults.remove, { resultId: wrong });
    else await t.mutation(internal.unresolvedResults.match, { resultId: wrong, to: '10' });
    await relink([corrected, settled]);
    await relink([settled]);
    expect((await linksOf(t)).filter(([title]) => title === plain.meet)).toEqual([[plain.meet, 145, '10']]);
  }
});

it('asks about a settled result that moves division beside its namesake, in the first read as in a replay', async () => {
  for (const [stays, leaves] of [[first, heavier], [heavier, first]] as const) {
    const t = await backend();
    await t.mutation(internal.ingest.upsertLifters, { sightings: [sighting('10'), sighting('20')] });
    await t.mutation(internal.ingest.upsertLiftingResults, { rows: [stays, leaves] });
    const relink = (theirs: Read) => t.mutation(internal.ingest.linkLifterResults, { names: [{ nameKey: 'avery vale', histories: [{ athleteId: '10', results: [sourceOf(stays)] }, { athleteId: '20', results: theirs.map(sourceOf) }] }] });
    await relink([leaves]);
    const junior = { ...leaves, age: "Junior Women's 63kg" };
    const stored = () => t.run(async (ctx) => await ctx.db.query('lifting_results').collect());
    await t.mutation(internal.ingest.upsertLiftingResults, { rows: [stays, junior] });
    const once = await stored();
    await t.mutation(internal.ingest.upsertLiftingResults, { rows: [stays, junior] });
    expect(await stored()).toEqual(once);
    const lifterOf = async () => (await stored()).filter((row) => row.age === junior.age).map((row) => row.lifterId ?? row.soleLifterId ?? 'none');
    await relink([leaves]);
    expect(await lifterOf()).toEqual(['none']);
    await relink([junior]);
    expect(await lifterOf()).toEqual(['20']);
  }
});

it.each(['USAW', 'USAMW'])('keeps the answer that a name is shared when the lifter\'s result takes the answered one\'s place in the table (%s)', async (federation) => {
  for (const next of [[{ ...altered }, juniorFirst], [first, juniorFirst], [juniorFirst]]) {
    const { t, from, evidence, read } = await oneKnownLifter(federation);
    const plain = { ...first, eventId: '910009', meet: 'Lakeside Open', date: '2026-10-01', snatchBest: 65, total: 145 };
    await t.mutation(internal.ingest.upsertLiftingResults, { rows: [plain] });
    await read([[first, heavier, zoe]]);
    for (const row of await evidence()) await t.mutation(internal.unresolvedResults.match, { resultId: row.resultId, to: row.total === 251 ? 'name' : '10' });
    await read([[first, juniorHeavier, zoe]]);
    for (const row of await evidence()) if (row.state === 'undecided') await t.mutation(internal.unresolvedResults.match, { resultId: row.resultId, to: 'name' });
    for (const row of await evidence()) if (row.state === 'left the table') await t.mutation(internal.unresolvedResults.remove, { resultId: row.resultId });
    for (let night = 0; night < 2; night += 1) {
      await t.mutation(internal.ingest.upsertLiftingResults, { rows: from([...next, zoe]) });
      await t.mutation(internal.ingest.linkLifterResults, linkedTo('10', [first, juniorFirst]));
      expect((await linksOf(t)).filter(([title]) => title === plain.meet)).toEqual([[plain.meet, 145, 'none']]);
      expect((await linksOf(t)).filter(([, total, lifter]) => total === 251 && lifter === '10')).toEqual([]);
    }
  }
});

it('places every settled namesake by the class their entries agree on, and by none when they differ', async () => {
  const open = (rows: Read) => rows.map((row) => ({ ...row, age: 'Open' }));
  const below = { ...zoe, snatchBest: 60, total: 140 };
  const lots = ['63kg', '63kg'];
  for (const { classes, settle, medal } of [
    { classes: lots, settle: 'both linked', medal: 'bronze' },
    { classes: ['63kg'], settle: 'matched to name', medal: 'bronze' },
    { classes: ['63kg', '94kg'], settle: 'one waits', medal: 'gold' },
  ]) {
    const t = await backend();
    await t.mutation(internal.ingest.upsertLifters, { sightings: [sighting('10'), sighting('20')] });
    await t.mutation(internal.ingest.upsertLiftingResults, { rows: open([first, heavier, below]) });
    const theirs = settle === 'both linked' ? open([heavier]) : [];
    await t.mutation(internal.ingest.linkLifterResults, { names: [{ nameKey: 'avery vale', histories: [{ athleteId: '10', results: open([first]).map(sourceOf) }, { athleteId: '20', results: theirs.map(sourceOf) }] }] });
    const waits = (await t.query(internal.unresolvedResults.ofEvent, { eventId: first.eventId })).find((row) => row.total === 251);
    if (settle === 'matched to name') await t.mutation(internal.unresolvedResults.match, { resultId: waits!.resultId, to: 'name' });
    await t.run(async (ctx) => {
      await ctx.db.insert('lifter_memberships', { membership: '500010', athleteId: '10' });
      for (const [i, weightClass] of classes.entries()) await ctx.db.insert('athletes', { meet, name, memberId: classes.length === 1 ? '500010' : String(i), age: 25, club: `Club ${i}`, wso: 'Fixture', gender: 'Women', weightClass, entryTotal: 0, adaptive: false });
    });
    await enter(t, [{ meet, name: zoe.name, memberId: '9', club: 'Lakeside WL' }]);
    expect(await clubStatsAt(t, meet, 'Lakeside WL')).toMatchObject({ athlete_results: [{ total: 140, total_medal: medal }] });
    expect(await t.query(api.results.groupMedals, { meets: [meet], members: [zoe.name], pass })).toMatchObject([{ [medal]: 1 }]);
  }
});

it('credits no club with an unlinked result of a name that waits at the meet', async () => {
  const t = await backend();
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [first, heavier, { ...juniorFirst, snatchBest: 70, total: 150 }] });
  await expectNoClubCredited(t);
});

it('gives no one below a medal when a namesake\'s entry is unclear, and keeps the credit when one club holds both entries', async () => {
  const open = (rows: Read) => rows.map((row) => ({ ...row, age: 'Open' }));
  const silverless = { ...zoe, snatchBest: 60, total: 140 };
  for (const [matched, clubs, credited] of [[false, ['Harbor WL', 'Summit WL'], []], [true, ['Harbor WL', 'Summit WL'], []], [false, ['Harbor WL', 'Harbor WL'], [{ total: 143, total_medal: 'silver' }]]] as const) {
    const t = await backend();
    await t.mutation(internal.ingest.upsertLifters, { sightings: [sighting('10')] });
    await t.mutation(internal.ingest.upsertLiftingResults, { rows: open([first, heavier, silverless]) });
    await t.mutation(internal.ingest.linkLifterResults, linkedTo('10', open([first])));
    const waits = (await t.query(internal.unresolvedResults.ofEvent, { eventId: first.eventId })).find((row) => row.total === 251)!.resultId;
    if (matched) await t.mutation(internal.unresolvedResults.match, { resultId: waits, to: 'name' });
    await enter(t, [...clubs.map((club, i) => ({ meet, name, memberId: String(i), club })), { meet, name: zoe.name, memberId: '9', club: 'Lakeside WL' }]);
    expect(await clubStatsAt(t, meet, 'Harbor WL')).toMatchObject({ athlete_results: credited });
    expect(await clubStatsAt(t, meet, 'Lakeside WL')).toMatchObject({ athlete_results: [{ total: 140, total_medal: 'bronze' }] });
    expect(await t.query(api.results.groupMedals, { meets: [meet], members: [zoe.name], pass })).toMatchObject([{ gold: 0, silver: 0, bronze: 1 }]);
  }
});

it('judges whether a name is shared by the links a relink is about to write', async () => {
  const t = await matchedToAnother();
  const plain = { ...first, eventId: '910009', meet: 'Lakeside Open', date: '2026-10-01', snatchBest: 65, total: 145 };
  const masters = (eventId: string, total: number) => ({ ...first, eventId, meet: `Masters ${eventId}`, date: '2026-10-02', total, federation: 'USAMW' });
  const others = async () => (await linksOf(t)).filter(([title]) => title !== meet);
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [first, altered] });
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [plain, masters('m1', 160)] });
  await t.mutation(internal.ingest.linkLifterResults, linkedTo('10', [first, altered]));
  expect(await others()).toEqual([['Lakeside Open', 145, '10'], ['Masters m1', 160, '10']]);
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [masters('m2', 161)] });
  await t.mutation(internal.ingest.linkLifterResults, linkedTo('10', [first]));
  expect(await others()).toEqual([['Lakeside Open', 145, 'none'], ['Masters m1', 160, '10'], ['Masters m2', 161, 'none']]);
  expect(await t.query(internal.unresolvedResults.ofEvent, { eventId: 'm2' })).toMatchObject([{ state: 'undecided', total: 161 }]);
});

it('leaves results their source dropped out of the checks and counts a person reads', async () => {
  const t = await backend();
  await t.run(async (ctx) => {
    await ctx.db.insert('meets', storedMeet(first));
    await ctx.db.insert('lifting_results', { ...first, nameKey: 'avery vale' });
    await ctx.db.insert('lifting_results', { ...heavier, eventId: '910002', meet: 'Riverbend Classic', age: 'Retired Class', nameKey: 'avery vale', identityConflict: 'unmatched' });
  });
  const listed = await t.run(async (ctx) => (await ctx.db.query('lifting_results').collect()).find((row) => row.total === 143)!._id);
  expect(await t.query(internal.resultMatches.rowMatches, { ids: [listed] })).toEqual([[]]);
  expect((await t.query(internal.resultDateChecks.resultDatePage, { cursor: null })).groups).toMatchObject([{ meet }]);
  expect(await t.mutation(internal.ingest.setMeetResultTitles, { meet, titles: ['Riverbend Classic'] })).toMatchObject({ results: { 'Riverbend Classic': 0 } });
  await expect(t.query(api.reference.nationalRankings, { ...ranking, ageCategory: 'Retired Class' })).rejects.toThrow('unknown age category');
});

it('refuses a table that lost many results waiting for a person, as it does for settled ones', async () => {
  const t = await backend();
  const people = Array.from({ length: 6 }, (_, i) => `Lost Lifter ${i}`);
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [zoe, ...people.flatMap((person) => [{ ...first, name: person }, { ...heavier, name: person }])] });
  const prune = (allowShrink: boolean) => t.mutation(internal.ingest.pruneEventResults, { eventId: first.eventId, keep: [{ meet, name: zoe.name, age, date: first.date }], allowShrink });
  await expect(prune(false)).rejects.toThrow('refusing to delete 12 of event 910001');
  expect(await prune(true)).toEqual({ deleted: 0, remaining: 0, unresolved: 12 });
  expect(await prune(false)).toEqual({ deleted: 0, remaining: 0, unresolved: 12 });
});

it('takes back a name\'s lifter mark once the only results matched to that lifter leave their meet', async () => {
  const t = await backend();
  const plain = { ...first, eventId: '910009', meet: 'Lakeside Open', date: '2026-10-01', total: 145 };
  await t.mutation(internal.ingest.upsertLifters, { sightings: [sighting('10')] });
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [plain, first, heavier] });
  for (const row of await t.query(internal.unresolvedResults.ofEvent, { eventId: first.eventId })) await t.mutation(internal.unresolvedResults.match, { resultId: row.resultId, to: '10' });
  await t.mutation(internal.ingest.linkLifterResults, linkedTo('10', []));
  const mark = async () => (await linksOf(t)).filter(([, total]) => total === 145);
  expect(await mark()).toEqual([['Lakeside Open', 145, '10']]);
  await t.mutation(internal.ingest.pruneEventResults, { eventId: first.eventId, keep: [{ meet, name: zoe.name, age, date: first.date }] });
  expect(await t.query(internal.lifters.queuedRelinks, {})).toEqual(['avery vale']);
  await t.mutation(internal.ingest.linkLifterResults, linkedTo('10', []));
  expect(await mark()).toEqual([['Lakeside Open', 145, 'none']]);
});

it('keeps a result matched by hand when the only copy under its meet\'s new title was dropped too', async () => {
  const t = await backend();
  await t.run(async (ctx) => {
    await ctx.db.insert('lifting_results', { ...first, nameKey: 'avery vale', lifterMatch: 'manual' });
    await ctx.db.insert('lifting_results', { ...first, meet: 'Riverbend Classic', nameKey: 'avery vale', identityConflict: 'unmatched' });
    await ctx.db.insert('lifting_results', { ...heavier, meet: 'Riverbend Classic', nameKey: 'avery vale' });
  });
  await t.mutation(internal.ingest.pruneEventResults, { eventId: first.eventId, keep: [{ meet: 'Riverbend Classic', name, age, date: first.date }] });
  expect(await t.run(async (ctx) => (await ctx.db.query('lifting_results').collect()).map((row) => [row.meet, row.identityConflict ?? 'none', row.nameShared ?? false]))).toEqual([[meet, 'unmatched', true], ['Riverbend Classic', 'unmatched', false], ['Riverbend Classic', 'none', false]]);
});

it('counts the one listed result again as soon as a person removes the twin its meet dropped', async () => {
  const t = await backend();
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [first, heavier] });
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [first] });
  const ranked = async () => JSON.parse((await t.query(api.reference.nationalRankings, ranking)).json ?? 'null').map((row: { total: number }) => row.total);
  expect(await ranked()).toEqual([]);
  const dropped = (await t.query(internal.unresolvedResults.ofEvent, { eventId: first.eventId })).find((row) => row.state === 'left the table');
  await t.mutation(internal.unresolvedResults.remove, { resultId: dropped!.resultId });
  await runAllJobsInScheduledOrder(t, 100);
  expect(await ranked()).toEqual([143]);
  expect(JSON.parse((await t.query(api.results.byNames, { names: [name], pass })).json)).toMatchObject([{ total: 143 }]);
  expect(await t.query(internal.lifters.queuedRelinks, {})).toEqual(['avery vale']);
});

it('marks a name\'s other results with its one lifter again once the result matched to someone else is withdrawn', async () => {
  const t = await matchedToAnother();
  const other = { ...first, eventId: '910009', meet: 'Lakeside Open', date: '2026-10-01', snatchBest: 64, total: 144 };
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [other] });
  await t.mutation(internal.ingest.linkLifterResults, linkedTo('10', [first]));
  const soles = () => t.run(async (ctx) => (await ctx.db.query('lifting_results').collect()).filter((row) => row.total === 144).map((row) => row.soleLifterId ?? 'none'));
  expect(await soles()).toEqual(['none']);
  await t.mutation(internal.ingest.pruneEventResults, { eventId: first.eventId, keep: [{ meet, name: 'Zoe Last', age, date: first.date }], allowShrink: true });
  await t.mutation(internal.ingest.linkLifterResults, linkedTo('10', [first]));
  expect(await soles()).toEqual(['none']);
  for (const row of await t.query(internal.unresolvedResults.ofEvent, { eventId: first.eventId })) if (row.total === 251) await t.mutation(internal.unresolvedResults.remove, { resultId: row.resultId });
  expect(await t.query(internal.lifters.queuedRelinks, {})).toEqual(['avery vale']);
  await t.run(async (ctx) => { await ctx.db.insert('lifting_results', { ...first, nameKey: 'avery vale', lifterId: '10', lifterMatch: 'history' }); });
  await t.mutation(internal.ingest.linkLifterResults, linkedTo('10', [first]));
  expect(await soles()).toEqual(['10']);
});

it('corrects a listed row in place beside a row its meet dropped, without adding another for a person to remove', async () => {
  const t = await backend();
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [{ ...first, bodyWeight: 57.1 }, first, heavier] });
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [first, heavier] });
  for (const rows of [[{ ...first, bodyWeight: 58.4 }, heavier], [heavier, { ...first, bodyWeight: 58.5 }], [heavier, { ...corrected, bodyWeight: 58.5 }]]) {
    expect(await t.mutation(internal.ingest.upsertLiftingResults, { rows })).toMatchObject({ inserted: 0, updated: 1 });
  }
  const stored = await t.run(async (ctx) => (await ctx.db.query('lifting_results').collect()).map((row) => [row.bodyWeight, row.total, row.identityConflict]));
  expect(stored.sort()).toEqual([[57.1, 143, 'unmatched'], [58.5, 146, 'collision'], [60.1, 251, 'collision']]);
});

it.each([['Junior first', "Junior Women's 63kg"], ['Open first', age]])('counts the last listed row of a name again whichever division its dropped twins are removed from first: %s', async (_order, startWith) => {
  const t = await backend();
  const junior = (row: typeof first) => ({ ...row, age: "Junior Women's 63kg" });
  const asked = () => t.query(internal.unresolvedResults.ofEvent, { eventId: first.eventId });
  const zoe = { ...first, name: 'Zoe Last' };
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [first, heavier, junior(first), junior(heavier), zoe] });
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [junior(heavier), zoe] });
  await t.mutation(internal.ingest.pruneEventResults, { eventId: first.eventId, keep: [junior(heavier), zoe].map(({ meet: title, name: lifter, age: division, date }) => ({ meet: title, name: lifter, age: division, date })) });
  const dropped = (await asked()).filter((row) => row.state === 'left the table');
  expect(dropped).toHaveLength(3);
  const inOrder = [...dropped.filter((row) => row.division === startWith), ...dropped.filter((row) => row.division !== startWith)];
  for (const { resultId } of inOrder) await t.mutation(internal.unresolvedResults.remove, { resultId });
  expect(await asked()).toEqual([]);
  expect(JSON.parse((await t.query(api.results.byNames, { names: [name], pass })).json)).toMatchObject([{ age: "Junior Women's 63kg", total: 251 }]);
});

it('keeps a result listed in two divisions waiting through a table that did not read whole, once its dropped twins are removed', async () => {
  const t = await backend();
  const listed = [heavier, { ...heavier, age: "Junior Women's 63kg" }];
  const known = { ...first, eventId: '910009', meet: 'Lakeside Open', date: '2026-10-01' };
  await t.mutation(internal.ingest.upsertLifters, { sightings: [sighting('10')] });
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [known] });
  await t.mutation(internal.ingest.linkLifterResults, linkedTo('10', [known]));
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: listed.flatMap((row) => [row, { ...first, age: row.age }]) });
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: listed });
  const asked = () => t.query(internal.unresolvedResults.ofEvent, { eventId: first.eventId });
  for (const row of await asked()) if (row.state === 'left the table') await t.mutation(internal.unresolvedResults.remove, { resultId: row.resultId });
  expect(await t.mutation(internal.ingest.upsertLiftingResults, { rows: listed, incomplete: true })).toMatchObject({ inserted: 0, ambiguous: 2 });
  await t.mutation(internal.ingest.linkLifterResults, linkedTo('10', [known]));
  expect((await asked()).map((row) => [row.total, row.state])).toEqual([[251, 'undecided'], [251, 'undecided']]);
  expect(JSON.parse((await t.query(api.results.byNames, { names: [name], pass })).json)).toMatchObject([{ meet: 'Lakeside Open' }]);
});

it('sends a name that stays unresolved to the back of the relink queue', async () => {
  const t = await backend();
  await t.mutation(internal.ingest.upsertLifters, { sightings: [sighting('10')] });
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [first, heavier] });
  await t.mutation(internal.ingest.queueLifterRelinks, { nameKeys: ['zoe last'] });
  expect(await t.query(internal.lifters.queuedRelinks, {})).toEqual(['avery vale', 'zoe last']);
  await t.mutation(internal.ingest.linkLifterResults, linkedTo('10', []));
  expect(await t.query(internal.lifters.queuedRelinks, {})).toEqual(['zoe last', 'avery vale']);
});

it('names every unresolved meet it can fit in the alert, counts the rest, and speaks up again when a listed meet gains one', async () => {
  const t = await backend();
  const pairAt = (i: number) => [first, heavier].map((row) => ({ ...row, eventId: String(920000 + i), meet: `Unresolved Fixture Weightlifting Championships ${i}` }));
  for (let i = 0; i < 40; i += 1) await t.mutation(internal.ingest.upsertLiftingResults, { rows: pairAt(i) });
  const alert = async () => {
    const { error, failedSources } = describeFailure(await t.action(internal.unresolvedResults.health, {}).then(() => null, (thrown: unknown) => thrown));
    return (await t.mutation(internal.cronStatus.finish, { job: 'unresolved-results', error, failedSources })).map((notice) => notice.detail);
  };
  const [opening] = await alert();
  expect(opening).toContain('80 result(s) of 40 meet(s)');
  expect(opening).toContain('10 more meet(s), 20 unresolved');
  expect(opening).not.toContain('truncated');
  expect(await alert()).toHaveLength(1);
  await t.mutation(internal.ingest.upsertLiftingResults, { rows: [...pairAt(0), { ...itemAt(pairAt(0), 0), snatchBest: 65, total: 145 }] });
  expect((await alert()).at(-1)).toContain('now also failing: Unresolved Fixture Weightlifting Championships 0 (event 920000), 3 unresolved');
});

it('keeps confirmed links and rankings through the first read of a pair stored before pairs were flagged', async () => {
  const t = await backend();
  await t.run(async (ctx) => {
    for (const [row, lifterId] of [[first, '10'], [heavier, '20']] as const) await ctx.db.insert('lifting_results', { ...row, nameKey: 'avery vale', lifterId, lifterMatch: 'history' });
  });
  expect(await t.mutation(internal.ingest.upsertLiftingResults, { rows: [heavier, first] })).toMatchObject({ updated: 2, ambiguous: 0 });
  expect(JSON.parse((await t.query(api.reference.nationalRankings, ranking)).json ?? 'null').map((row: { total: number }) => row.total)).toEqual([251, 143]);
  expect(await t.query(internal.lifters.queuedRelinks, {})).toEqual(['avery vale']);
});

it('stores a meet whose table repeats one row more often than a batch holds', async () => {
  const t = await backend();
  mockMeet([...Array.from({ length: 201 }, () => first), { ...first, name: 'Zoe Last' }]);
  expect((await t.action(internal.scrapers.sport80.run, { only: ['910001'], years: [2026] })).failed).toEqual([]);
  expect(await t.run(async (ctx) => (await ctx.db.query('lifting_results').collect()).map((row) => row.name).sort())).toEqual([name, 'Zoe Last']);
});
