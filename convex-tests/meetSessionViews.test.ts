import { itemAt } from '../convex/lib/json';
import { meetSessionKey, meetSessionPrefix, wsoKey } from '../convex/lib/viewKeys';
import { readViewJsonAnyAge, viewHeader } from '../convex/lib/views';
import { athletesSessions } from '../convex/meets';
import { buildMeet, buildWso } from '../convex/views';
import { ANONYMOUS_AUTH, fakeDb, handlerOf } from './support/fakeDb';

const MEET = 'Spring Open';
const LONG_CLUB = 'x'.repeat(400_000);

const athlete = (name: string, sessionNumber: number, over: Record<string, unknown> = {}) => ({
  memberId: name,
  name,
  age: 30,
  club: 'Club',
  gender: 'Women',
  weightClass: '64',
  entryTotal: 150,
  sessionNumber,
  sessionPlatform: 'Red',
  meet: MEET,
  adaptive: false,
  ...over,
});

const session = (sessionId: number, over: Record<string, unknown> = {}) => ({
  date: '2026-04-01',
  sessionId,
  startTime: '09:00',
  weighInTime: '07:00',
  platform: 'Red',
  weightClass: '64',
  meet: MEET,
  ...over,
});

const SEED = {
  athletes: [athlete('Ada', 1), athlete('Bea', 2), athlete('Cy', 10), athlete('Dee', 1, { meet: `${MEET} 2` })],
  session_schedule: [session(1), session(2), session(10), session(1, { meet: `${MEET} 2` })],
};

type Fake = ReturnType<typeof fakeDb>;
type Stored = Record<string, unknown> & { _id: string };

const build = async (fake: Fake, meet = MEET) => await handlerOf<{ meet: string }>(buildMeet)({ db: fake.db }, { meet });

async function built(seed: Record<string, Record<string, unknown>[]> = SEED) {
  const fake = fakeDb(seed);
  await build(fake);
  return fake;
}

const removeWhere = async (fake: Fake, table: string, matches: (doc: Stored) => boolean) => {
  for (const doc of fake.docs(table).filter(matches)) await fake.db.delete(doc._id);
};

const ofMeetSessions = (fake: Fake, table: 'views' | 'view_chunks', meet = MEET) =>
  fake.docs(table).filter((doc) => String(doc.key).startsWith(meetSessionPrefix(meet)));

const storedSessions = (fake: Fake) => {
  const headers = ofMeetSessions(fake, 'views').map((doc) => doc.key);
  expect(new Set(ofMeetSessions(fake, 'view_chunks').map((doc) => doc.key))).toEqual(new Set(headers));
  return headers.sort();
};

const sessionKeys = (...numbers: number[]) => numbers.map((number) => meetSessionKey(MEET, number)).sort();

const chunksOfSession = (fake: Fake, number: number) =>
  fake.docs('view_chunks').filter((doc) => doc.key === meetSessionKey(MEET, number));

const headerOfSession = async (fake: Fake, number: number) => (await viewHeader({ db: fake.db } as never, meetSessionKey(MEET, number)))!;

const startList = async (fake: Fake, args: Record<string, unknown>) =>
  await handlerOf<Record<string, unknown>, { etag: string; json?: string }>(athletesSessions)({ db: fake.db, auth: ANONYMOUS_AUTH }, { meet: MEET, ...args });

const namesIn = (json: string | null | undefined) => (JSON.parse(json!) as { name: string }[]).map((row) => row.name);

describe('the session views of a rebuilt meet', () => {
  afterEach(() => jest.restoreAllMocks());

  it('keep their chunks and documents when nothing changed, and still record the new build', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000);
    const fake = await built();
    const before = { views: ofMeetSessions(fake, 'views'), chunks: fake.docs('view_chunks'), answer: await startList(fake, { sessionNumber: 1 }) };
    await fake.db.insert('data_versions', { table: 'athletes', version: 7 });
    now.mockReturnValue(2_000);
    const inserted = jest.spyOn(fake.db, 'insert');
    const deleted = jest.spyOn(fake.db, 'delete');
    await build(fake);
    expect(inserted).not.toHaveBeenCalled();
    expect(deleted).not.toHaveBeenCalled();
    expect(fake.docs('view_chunks')).toEqual(before.chunks);
    const sources = [{ table: 'athletes', version: 7 }, { table: 'session_schedule', version: 0 }];
    expect(ofMeetSessions(fake, 'views')).toEqual(before.views.map((view) => ({ ...view, built_at: 2_000, sources })));
    expect(await startList(fake, { sessionNumber: 1 })).toEqual(before.answer);
    expect(await startList(fake, { sessionNumber: 1, ifNoneMatch: before.answer.etag })).toEqual({ etag: before.answer.etag });
  });

  it('rewrite only the session that changed', async () => {
    const fake = await built();
    const [ada] = fake.docs('athletes');
    const untouched = [...chunksOfSession(fake, 2), ...chunksOfSession(fake, 10)];
    const { etag } = await headerOfSession(fake, 1);
    await fake.db.patch(ada!._id, { entryTotal: 175 });
    await build(fake);
    expect([...chunksOfSession(fake, 2), ...chunksOfSession(fake, 10)]).toEqual(untouched);
    expect((await headerOfSession(fake, 1)).etag).not.toBe(etag);
    expect((await startList(fake, { sessionNumber: 1 })).json).toContain('"entry_total":175');
  });

  it.each([
    [1, [2, 10]],
    [10, [1, 2]],
  ])('go with session %i alone when it is removed, matched by its whole key', async (removed, kept) => {
    const fake = await built();
    await build(fake, `${MEET} 2`);
    const keptChunks = kept.flatMap((number) => chunksOfSession(fake, number));
    const otherMeet = ofMeetSessions(fake, 'view_chunks', `${MEET} 2`);
    expect(otherMeet).toHaveLength(1);
    expect(storedSessions(fake)).toEqual(sessionKeys(1, 2, 10));
    await removeWhere(fake, 'session_schedule', (doc) => doc.meet === MEET && doc.sessionId === removed);
    await removeWhere(fake, 'athletes', (doc) => doc.meet === MEET && doc.sessionNumber === removed);
    await build(fake);
    expect(storedSessions(fake)).toEqual(sessionKeys(...kept));
    expect(kept.flatMap((number) => chunksOfSession(fake, number))).toEqual(keptChunks);
    expect(ofMeetSessions(fake, 'view_chunks', `${MEET} 2`)).toEqual(otherMeet);
    expect(namesIn((await startList(fake, { sessionNumber: removed })).json)).toEqual([]);
  });

  it.each(['session_schedule', 'athletes'])('are all deleted when the meet’s %s rows are', async (table) => {
    const fake = await built();
    await removeWhere(fake, table, (doc) => doc.meet === MEET);
    await build(fake);
    expect(storedSessions(fake)).toEqual([]);
  });

  it('keep no chunk of a longer build when a session shrinks, and read back whole when it grows', async () => {
    const lifters = ['Ada', 'Bea', 'Cy'].map((name) => athlete(name, 1, { club: LONG_CLUB }));
    const fake = await built({ athletes: lifters, session_schedule: [session(1)] });
    expect(chunksOfSession(fake, 1).length).toBeGreaterThan(1);
    expect(namesIn((await startList(fake, { sessionNumber: 1 })).json)).toEqual(['Ada', 'Bea', 'Cy']);
    await removeWhere(fake, 'athletes', (doc) => doc.name !== 'Ada');
    await build(fake);
    expect(chunksOfSession(fake, 1).map((chunk) => chunk.index)).toEqual([0]);
    expect((await headerOfSession(fake, 1)).chunk_count).toBe(1);
    expect(namesIn((await startList(fake, { sessionNumber: 1 })).json)).toEqual(['Ada']);
    for (const lifter of lifters.slice(1)) await fake.db.insert('athletes', lifter);
    await build(fake);
    expect(chunksOfSession(fake, 1)).toHaveLength((await headerOfSession(fake, 1)).chunk_count);
    expect(namesIn((await startList(fake, { sessionNumber: 1 })).json)).toEqual(['Ada', 'Bea', 'Cy']);
  });
});

describe('the record views of each WSO', () => {
  const record = (wso: string) => ({ wso, ageCategory: 'Senior', gender: 'Men', weightClass: '79', snatchRecord: 100 });

  it('go with a WSO that no longer has records, and the others keep their chunks', async () => {
    const fake = fakeDb({ wso_records: [record('Georgia'), record('New England')] });
    const ctx = { db: fake.db } as never;
    await handlerOf(buildWso)(ctx, {});
    expect(await readViewJsonAnyAge(ctx, wsoKey('Georgia'))).not.toBeNull();
    const kept = fake.docs('view_chunks').filter((doc) => doc.key === wsoKey('New England'));
    expect(kept).toHaveLength(1);
    await fake.db.delete(itemAt(fake.docs('wso_records'), 0)._id);
    await handlerOf(buildWso)(ctx, {});
    expect(await readViewJsonAnyAge(ctx, wsoKey('Georgia'))).toBeNull();
    expect(fake.docs('view_chunks').filter((doc) => doc.key === wsoKey('Georgia'))).toEqual([]);
    expect(fake.docs('view_chunks').filter((doc) => doc.key === wsoKey('New England'))).toEqual(kept);
  });
});
