import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { api, internal } from '../../convex/_generated/api';
import { itemAt } from '../../convex/lib/json';
import { historyMismatches } from './viewOracle';
import { advanceClock, chaosBackend, injectedFailure, installChaosClock, interruptBeforeSteps, pendingJobs, runJobsByHand, withActionSteps, type ChaosBackend } from './world';

const clock = installChaosClock(Date.parse('2026-12-28T12:00:00Z'));

const NAME = 'Jane Doe';
const RENAMED = 'Jane Smith';
const REMOVED = '501';
const NAMESAKE = '777';
const EVENTS = 4;
const MEET = 'Spring Open';
const DIVISION = "Women's Junior 58kg";

const people = [{ athleteId: REMOVED, membership: '100100', best: 40 }, { athleteId: NAMESAKE, membership: '200200', best: 60 }] as const;

const performance = (event: number, best: number) => ({ date: `2026-0${event + 1}-01`, meet: `Meet ${event}`, age: DIVISION, snatchBest: best + event, cjBest: best + 10, total: best * 2 + 10 + event });
const imported = (event: number, best: number, name: string) => ({ ...performance(event, best), eventId: `e${event}`, name, federation: 'USAW', adaptive: false });
const importEvent = (t: ChaosBackend, event: number) =>
  t.mutation(internal.ingest.upsertLiftingResults, { rows: people.filter((_, person) => (event + person) % 2 === 0).map(({ best }) => imported(event, best, NAME)) });

const sight = (t: ChaosBackend, name = NAME, membership?: string) =>
  t.mutation(internal.ingest.upsertLifters, {
    sightings: people.map((person) => ({ athleteId: person.athleteId, membership: (person.athleteId === REMOVED && membership) || person.membership, name: person.athleteId === REMOVED ? name : NAME, gender: 'Women', birthYear: 2008, club: null, wso: null, date: '2026-05-01' })),
  });

const histories = people.map(({ athleteId, best }, person) => ({
  athleteId,
  results: Array.from({ length: EVENTS }, (_, event) => event).filter((event) => (event + person) % 2 === 0).map((event) => performance(event, best)),
}));
const link = (t: ChaosBackend) => t.mutation(internal.ingest.linkLifterResults, { names: [{ nameKey: 'jane doe', histories }] });

const enter = (t: ChaosBackend, name: string, memberId: string) =>
  t.mutation(internal.ingest.upsertEntryAthletes, { meet: MEET, rows: [{ meet: MEET, memberId, name, age: 18, club: 'Oak', gender: 'Women', weightClass: '58', entryTotal: 90 }] });

const finishRemovals = async (t: ChaosBackend) => await runJobsByHand(t, await pendingJobs(t, (name) => name === 'athleteSuppression:finishRemoval'));

const follow = async (t: ChaosBackend) => {
  const outcomes = await finishRemovals(t);
  expect(outcomes.filter(({ error }) => error !== undefined)).toEqual([]);
};

const failOnce = (name: string) => interruptBeforeSteps([{ before: name, occurrence: 0, what: null }], async (_what, step) => { throw injectedFailure(step); });

const everything = (t: ChaosBackend) =>
  t.run(async ({ db }) => ({
    results: (await db.query('lifting_results').take(100)).map(({ total, lifterId }) => ({ total, lifterId })).sort((a, b) => Number(a.total) - Number(b.total)),
    entrants: (await db.query('athletes').take(100)).map(({ name }) => name),
    withheld: (await db.query('withheld_results').take(100)).length,
    suppressed: await db.query('suppressed_athletes').take(100),
  }));

const totalsOf = (person: number) => itemAt(histories, person).results.map(({ total }) => total).sort((a, b) => a - b);

const step = fc.oneof(
  fc.record({ kind: fc.constant('import' as const), event: fc.nat(EVENTS - 1) }),
  fc.record({ kind: fc.constantFrom('sight' as const, 'link' as const, 'enter' as const), event: fc.constant(0) }),
);
type Step = typeof step extends fc.Arbitrary<infer T> ? T : never;

async function perform(t: ChaosBackend, { kind, event }: Step) {
  if (kind === 'import') await importEvent(t, event);
  if (kind === 'sight') await sight(t);
  if (kind === 'link') await link(t);
  if (kind === 'enter') await enter(t, NAME, '100100');
  advanceClock(1);
}

it('a removed athlete never returns and the namesake loses nothing, whatever the imports do during the removal', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(step, { maxLength: 8 }), fc.array(fc.record({ before: fc.constantFrom('athleteSuppression:add', 'athleteSuppression:removeRows'), occurrence: fc.nat(3), what: step }), { maxLength: 4 }), fc.array(step, { maxLength: 8 }), async (before, during, after) => {
      clock.restartClock();
      const t = chaosBackend();
      await sight(t);
      for (const change of before) await perform(t, change);
      await withActionSteps(interruptBeforeSteps(during, (change) => perform(t, change)), () =>
        t.action(internal.athleteSuppression.removeAthlete, { names: [NAME], athleteIds: [REMOVED], dryRun: false }));
      await t.action(internal.athleteSuppression.sweep, { dryRun: false });
      for (const change of after) await perform(t, change);

      for (let event = 0; event < EVENTS; event += 1) await importEvent(t, event);
      await link(t);
      const settled = await everything(t);
      expect(settled.results).toEqual(totalsOf(1).map((total) => ({ total, lifterId: NAMESAKE })));
      expect(settled.entrants).toEqual([]);
      expect(await historyMismatches(t)).toEqual([]);

      await enter(t, RENAMED, '300300');
      await sight(t, RENAMED, '300300');
      await withActionSteps(interruptBeforeSteps([{ before: 'athleteSuppression:extend', occurrence: 0, what: null }], () => enter(t, RENAMED, '300300').then(() => undefined)), () => follow(t));
      await enter(t, RENAMED, '300300');
      expect((await everything(t)).entrants).toEqual([]);
      expect(await t.query(internal.athleteSuppression.list, {})).toEqual([expect.not.objectContaining({ sweepDue: true })]);

      await t.mutation(internal.athleteSuppression.allowAgain, { id: itemAt(settled.suppressed, 0)._id });
      await sight(t);
      await link(t);
      for (let event = 0; event < EVENTS; event += 1) await importEvent(t, event);
      await link(t);
      const allowed = await everything(t);
      expect(allowed.results.map(({ total }) => total)).toEqual([...totalsOf(0), ...totalsOf(1)].sort((a, b) => a - b));
      expect(allowed.withheld).toBe(0);
    }),
  );
});

it.each(['athleteSuppression:extend', 'athleteSuppression:removeRows', 'athleteSuppression:settle'])('a removal that dies before %s is finished by its retry', async (name) => {
  clock.restartClock();
  const t = chaosBackend();
  await enter(t, NAME, '100100');
  await sight(t);
  const removal = { names: [NAME], athleteIds: [REMOVED], dryRun: false };
  if (name === 'athleteSuppression:extend') await t.mutation(internal.athleteSuppression.add, { athlete: { nameKeys: ['jane doe'], memberIds: ['100100'], athleteIds: [REMOVED], otherAthleteIds: [] } });
  else await expect(withActionSteps(failOnce(name), () => t.action(internal.athleteSuppression.removeAthlete, removal))).rejects.toThrow('chaos: injected failure');
  if (name === 'athleteSuppression:extend') {
    await sight(t);
    expect((await withActionSteps(failOnce(name), () => finishRemovals(t))).filter(({ error }) => error !== undefined)).toHaveLength(1);
    expect((await everything(t)).entrants).toEqual([NAME]);
  }
  await follow(t);
  expect((await everything(t)).entrants).toEqual([]);
  expect((await everything(t)).suppressed).toEqual([expect.not.objectContaining({ sweepDue: true })]);
});

it('an acceptance delivered late, twice or beside another account is one record of the moment it was given', async () => {
  const delivery = fc.record({ user: fc.constantFrom('first', 'second'), ago: fc.integer({ min: -5_000, max: 60_000 }) });
  await fc.assert(
    fc.asyncProperty(fc.array(delivery, { minLength: 1, maxLength: 12 }), async (deliveries) => {
      clock.restartClock();
      const t = chaosBackend();
      const given = new Map<string, number>();
      for (const { user, ago } of deliveries) {
        const acceptedAt = Date.now() - ago;
        const answer = await t.withIdentity({ subject: user }).mutation(api.policyAcceptances.record, { acceptedAt });
        if (!given.has(user)) given.set(user, Math.min(acceptedAt, Date.now()));
        expect(answer.accepted_at).toBe(given.get(user));
        for (const other of ['first', 'second']) {
          expect(await t.withIdentity({ subject: other }).query(api.policyAcceptances.isDue, { accountCreatedAt: Date.now() })).toEqual({ due: !given.has(other) });
        }
        advanceClock(1_000);
      }
      const stored = await t.run(({ db }) => db.query('policy_acceptances').take(100));
      expect(new Map(stored.map(({ userId, acceptedAt }) => [userId, acceptedAt]))).toEqual(given);
      expect(stored).toHaveLength(given.size);
    }),
  );
});

it("an account holds the last age group its devices reported, in one row, and nothing of another account's", async () => {
  const report = fc.record({ user: fc.constantFrom('first', 'second'), group: fc.constantFrom('under13', '13to17', 'adult') });
  await fc.assert(
    fc.asyncProperty(fc.array(report, { minLength: 1, maxLength: 12 }), async (reports) => {
      clock.restartClock();
      const t = chaosBackend();
      const known = new Map<string, string>();
      for (const { user, group } of reports) {
        if (group === 'adult') known.delete(user);
        else known.set(user, group);
        expect(await t.withIdentity({ subject: user }).mutation(api.ageGroups.record, { group })).toEqual({ group: known.get(user) ?? null });
        for (const other of ['first', 'second']) {
          expect(await t.withIdentity({ subject: other }).query(api.ageGroups.mine, {})).toEqual({ group: known.get(other) ?? null });
        }
      }
      const stored = await t.run(({ db }) => db.query('age_groups').take(100));
      expect(new Map(stored.map(({ userId, group }) => [userId, group]))).toEqual(known);
      expect(stored).toHaveLength(known.size);
    }),
  );
});
