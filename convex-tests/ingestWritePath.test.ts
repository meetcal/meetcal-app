import { readFileSync } from 'fs';
import { join } from 'path';
import { fakeMutationCtx, handlerOf } from './support/fakeDb';
import {
  deleteLiftingResults,
  deleteMissingIntlRankingGroups,
  pruneEventResults,
  replaceMeetAthletes,
  replaceMeetSchedule,
  deleteQualifyingTotalSet,
  renameQualifyingTotalSet,
  replaceQualifyingTotalSet,
  replaceRecordSet,
  replaceWsoRecordSet,
  setMeetSourceId,
  syncUsamwEvents,
  updateMeetStatuses,
  upsertEntryAthletes,
  upsertLiftingResults,
  upsertMeets,
} from '../convex/ingest';
import { itemAt } from '../convex/lib/json';
import { parseUsamwEvents } from '../convex/scrapers/parse/usamwEvents';

type Row = Record<string, unknown>;

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

const result = (name: string, extra: Row = {}): Row => ({
  eventId: '100',
  meet: 'Open',
  date: '2026-09-01',
  name,
  total: 200,
  adaptive: false,
  federation: 'USAW',
  ...extra,
});

const upsertResults = handlerOf<{ rows: Row[]; allowShrink?: boolean }, Record<string, number>>(upsertLiftingResults);

describe('result identity: event, meet, folded name, age category (#132)', () => {
  it('stores one row for one athlete however the name is cased or spaced, and keys their history by it', async () => {
    const { ctx, rows, scheduled } = fakeMutationCtx();
    expect(await upsertResults(ctx, { rows: [result('John Smith')] })).toMatchObject({ inserted: 1 });
    expect(await upsertResults(ctx, { rows: [result('JOHN  smith', { total: 210 })] })).toMatchObject({ inserted: 0, updated: 1 });
    expect(rows('lifting_results')).toEqual([expect.objectContaining({ name: 'JOHN  smith', nameKey: 'john smith', total: 210 })]);
    const history = rows('athlete_history');
    expect(history).toHaveLength(1);
    expect(itemAt(history, 0).nameKey).toBe('john smith');
    expect(JSON.parse(itemAt(history, 0).json as string)).toHaveLength(1);
    expect(rows('athlete_summary')).toHaveLength(1);
    expect(rows('data_versions')).toEqual([{ table: 'lifting_results', version: 2 }]);
    expect(rows('view_hints').map((h) => `${h.kind}:${h.key}`).sort()).toEqual(
      ['athlete:john smith', 'meet:Open', 'name:JOHN  smith', 'name:John Smith'].sort(),
    );
    expect(scheduled.map((s) => s.name)).toEqual(['views:refresh']);
  });

  it('keeps an athlete entered in two age categories at one meet as two rows, and a re-sync writes nothing', async () => {
    const { ctx, rows } = fakeMutationCtx();
    const payload = [result('Ann Lee', { age: 'Masters 35', total: 150 }), result('Ann Lee', { age: 'Open', total: 151 })];
    expect(await upsertResults(ctx, { rows: payload })).toMatchObject({ inserted: 2 });
    expect(await upsertResults(ctx, { rows: payload })).toMatchObject({ inserted: 0, updated: 0, unchanged: 2 });
    expect(rows('lifting_results').map((r) => [r.age, r.total])).toEqual([
      ['Masters 35', 150],
      ['Open', 151],
    ]);
    expect(rows('data_versions')).toEqual([{ table: 'lifting_results', version: 1 }]);
    expect(rows('view_hints').filter((h) => h.kind === 'nat').map((h) => h.key).sort()).toEqual(['["USAW","Masters 35"]', '["USAW","Open"]']);
  });

  it('deletes a second stored copy of the row it updates, keeping the exact spelling', async () => {
    const { ctx, rows } = fakeMutationCtx({
      lifting_results: [
        { ...result('John Smith'), nameKey: 'john smith' },
        { ...result('John  Smith'), nameKey: 'john smith' },
        { ...result('John Smith', { meet: 'Other' }), nameKey: 'john smith' },
      ],
    });
    expect(await upsertResults(ctx, { rows: [result('John  Smith', { total: 205 })] })).toMatchObject({ updated: 1, duplicates: 1 });
    expect(rows('lifting_results').map((r) => [r.meet, r.name, r.total])).toEqual([
      ['Open', 'John  Smith', 205],
      ['Other', 'John Smith', 200],
    ]);
  });

  it('matches a row stored under an older key rule, and rekeys it', async () => {
    const { ctx, rows } = fakeMutationCtx({ lifting_results: [{ ...result('Jose\u0301 Pe'), nameKey: 'jose\u0301 pe' }] });
    expect(await upsertResults(ctx, { rows: [result('Jos\u00e9 Pe')] })).toMatchObject({ inserted: 0, updated: 1 });
    expect(rows('lifting_results')).toEqual([expect.objectContaining({ nameKey: 'jos\u00e9 pe' })]);
  });

  it('deletes by the same identity: every spelling, one age category or all', async () => {
    const remove = handlerOf<{ keys: Row[] }, { deleted: number }>(deleteLiftingResults);
    const seed = () =>
      fakeMutationCtx({
        lifting_results: [result('Ann Lee', { age: 'Open' }), result('ann  lee', { age: 'Open' }), result('Ann Lee', { age: 'Masters 35' }), result('Bo Kim')],
      });
    const one = seed();
    expect(await remove(one.ctx, { keys: [{ eventId: '100', meet: 'Open', name: 'ANN LEE', age: 'Open' }] })).toEqual({ deleted: 2 });
    expect(one.rows('lifting_results').map((r) => r.age ?? null)).toEqual(['Masters 35', null]);
    const all = seed();
    expect(await remove(all.ctx, { keys: [{ eventId: '100', meet: 'Open', name: 'Ann Lee' }] })).toEqual({ deleted: 3 });
    expect(all.rows('lifting_results').map((r) => r.name)).toEqual(['Bo Kim']);
    expect(all.rows('athlete_history')).toEqual([]);
  });

  it('prunes on the same identity: a respaced name or a new age category is no stale row to count', async () => {
    const prune = handlerOf<{ eventId: string; keep: Row[]; allowShrink?: boolean }, { deleted: number; remaining: number; unresolved: number }>(pruneEventResults);
    const names = Array.from({ length: 20 }, (_, i) => `Athlete ${i}`);
    const { ctx, rows } = fakeMutationCtx({
      lifting_results: [...names.map((name) => result(name, { age: 'Open' })), result('John  Smith', { age: 'Open' }), result('Ann Lee', { age: 'Junior' })],
    });
    const keep = [...names, 'John Smith'].map((name) => ({ meet: 'Open', name, age: 'Open', date: '2026-09-01' })).concat([{ meet: 'Open', name: 'Ann Lee', age: 'Open', date: '2026-09-01' }]);
    expect(await prune(ctx, { eventId: '100', keep })).toEqual({ deleted: 1, remaining: 0, unresolved: 0 });
    expect(rows('lifting_results').some((r) => r.name === 'John  Smith')).toBe(true);
    expect(rows('lifting_results').some((r) => r.name === 'Ann Lee')).toBe(false);
  });
});

describe("an event id holding two of a meet's editions (#369)", () => {
  const dallas = (date: string, total: number, extra: Row = {}) => result('Brandon Victorian', { eventId: '4598', meet: 'Dallas', date, total, ...extra });

  it("updates this year's row and leaves another year's result under the same identity alone", async () => {
    const { ctx, rows } = fakeMutationCtx({ lifting_results: [dallas('2020-10-31', 275), dallas('2021-10-24', 310)] });
    expect(await upsertResults(ctx, { rows: [dallas('2021-10-24', 312)] })).toMatchObject({ updated: 1, duplicates: 0 });
    expect(rows('lifting_results').map((r) => [r.date, r.total])).toEqual([
      ['2020-10-31', 275],
      ['2021-10-24', 312],
    ]);
    expect(await upsertResults(ctx, { rows: [dallas('2022-10-22', 300)] })).toMatchObject({ inserted: 1, updated: 0 });
    expect(rows('lifting_results')).toHaveLength(3);
  });

  it("never takes another edition's row for this one, even with the same values", async () => {
    const { ctx, rows } = fakeMutationCtx({ lifting_results: [dallas('2020-10-31', 275, { bodyWeight: 80.4 })] });
    expect(await upsertResults(ctx, { rows: [dallas('2021-10-24', 275, { bodyWeight: 80.4 })] })).toMatchObject({ inserted: 1, updated: 0 });
    expect(rows('lifting_results').map((r) => r.date)).toEqual(['2020-10-31', '2021-10-24']);
  });

  it('takes a row dated across New Year as the same edition', async () => {
    const { ctx, rows } = fakeMutationCtx({ lifting_results: [dallas('2023-01-05', 200)] });
    expect(await upsertResults(ctx, { rows: [dallas('2022-12-31', 200)] })).toMatchObject({ inserted: 0, updated: 1 });
    expect(rows('lifting_results').map((r) => r.date)).toEqual(['2022-12-31']);
  });

  it("updates this edition's row even when another edition's holds the same values", async () => {
    const { ctx, rows } = fakeMutationCtx({
      lifting_results: [dallas('2020-10-31', 275, { bodyWeight: 80.4 }), dallas('2021-10-24', 310, { bodyWeight: 80.9 })],
    });
    expect(await upsertResults(ctx, { rows: [dallas('2021-10-24', 275, { bodyWeight: 80.4 })] })).toMatchObject({ updated: 1, duplicates: 0 });
    expect(rows('lifting_results').map((r) => [r.date, r.total])).toEqual([
      ['2020-10-31', 275],
      ['2021-10-24', 275],
    ]);
  });

  it("prunes only the payload's edition", async () => {
    const prune = handlerOf<{ eventId: string; keep: Row[] }, { deleted: number; remaining: number; unresolved: number }>(pruneEventResults);
    const { ctx, rows } = fakeMutationCtx({
      lifting_results: [dallas('2020-10-31', 275), dallas('2021-10-24', 310), result('Withdrawn', { eventId: '4598', meet: 'Dallas', date: '2021-10-24' })],
    });
    expect(await prune(ctx, { eventId: '4598', keep: [{ meet: 'Dallas', name: 'Brandon Victorian', age: null, date: '2021-10-24' }] })).toEqual({
      deleted: 1,
      remaining: 0,
      unresolved: 0,
    });
    expect(rows('lifting_results').map((r) => [r.name, r.date])).toEqual([
      ['Brandon Victorian', '2020-10-31'],
      ['Brandon Victorian', '2021-10-24'],
    ]);
  });
});

const meetRow = (name: string, extra: Row = {}): Row => ({
  name,
  venueName: 'Hall',
  venueStreet: '1 Main St',
  venueCity: 'Columbus',
  venueState: 'OH',
  venueZip: '43004',
  timeZone: 'America/New_York',
  startDate: '2026-11-07',
  endDate: '2026-11-08',
  status: 'upcoming',
  federation: 'USAW',
  ...extra,
});
const NOW = Date.UTC(2026, 9, 12, 16);

describe('meet writes', () => {
  const upsert = handlerOf<{ rows: Row[] }, { wasInsert: boolean; wasChanged: boolean; storedAs?: string; retitledFrom?: string }[]>(upsertMeets);
  beforeEach(() => jest.spyOn(Date, 'now').mockReturnValue(NOW));

  it('keeps a completed meet completed when its dates move into the future', async () => {
    const { ctx, rows } = fakeMutationCtx({ meets: [{ ...meetRow('Fall Open', { startDate: '2026-06-07', endDate: '2026-06-08', status: 'completed' }), updatedAt: 1 }] });
    expect(await upsert(ctx, { rows: [meetRow('Fall Open')] })).toEqual([{ wasInsert: false, wasChanged: true }]);
    expect(rows('meets')).toEqual([expect.objectContaining({ status: 'completed', startDate: '2026-11-07', updatedAt: NOW })]);
    expect(await upsert(ctx, { rows: [meetRow('Fall Open')] })).toEqual([{ wasInsert: false, wasChanged: false }]);
  });

  it('stores what the dates say: completed when past, ongoing when under way (#160)', async () => {
    const { ctx, rows } = fakeMutationCtx();
    await upsert(ctx, {
      rows: [meetRow('Past', { startDate: '2026-10-01', endDate: '2026-10-02' }), meetRow('Now', { startDate: '2026-10-11', endDate: '2026-10-12' })],
    });
    expect(rows('meets').map((m) => [m.name, m.status])).toEqual([
      ['Past', 'completed'],
      ['Now', 'ongoing'],
    ]);
  });

  it("never takes over another federation's meet of the same name (#159)", async () => {
    const usamw = { ...meetRow('2027 Masters Nationals', { federation: 'USAMW', venueCity: 'Reno', venueState: 'NV', timeZone: 'America/Los_Angeles' }), updatedAt: 1 };
    const { ctx, rows } = fakeMutationCtx({ meets: [usamw] });
    expect(await upsert(ctx, { rows: [meetRow('2027 Masters Nationals')] })).toEqual([
      { wasInsert: true, wasChanged: true, storedAs: '2027 Masters Nationals (USAW)' },
    ]);
    expect(await upsert(ctx, { rows: [meetRow('2027 Masters Nationals', { venueName: 'Arena' })] })).toEqual([
      { wasInsert: false, wasChanged: true, storedAs: '2027 Masters Nationals (USAW)' },
    ]);
    expect(rows('meets').map((m) => [m.name, m.federation, m.venueCity, m.venueName])).toEqual([
      ['2027 Masters Nationals', 'USAMW', 'Reno', 'Hall'],
      ['2027 Masters Nationals (USAW)', 'USAW', 'Columbus', 'Arena'],
    ]);
  });

  it('never takes a meet the source really calls "<name> (<federation>)" for a disambiguated one (#159)', async () => {
    const { ctx, rows } = fakeMutationCtx({
      meets: [
        { ...meetRow('Open'), updatedAt: 1 },
        { ...meetRow('Open (USAMW)', { federation: 'USAMW', venueCity: 'Reno' }), updatedAt: 1 },
      ],
    });
    const usamwOpen = meetRow('Open', { federation: 'USAMW', venueCity: 'Tampa' });
    expect(await upsert(ctx, { rows: [usamwOpen] })).toEqual([{ wasInsert: true, wasChanged: true, storedAs: 'Open (USAMW 2)' }]);
    expect(await upsert(ctx, { rows: [usamwOpen] })).toEqual([{ wasInsert: false, wasChanged: false, storedAs: 'Open (USAMW 2)' }]);
    expect(await upsert(ctx, { rows: [meetRow('Open (USAMW)', { federation: 'USAMW', venueCity: 'Reno' })] })).toEqual([{ wasInsert: false, wasChanged: false }]);
    expect(rows('meets').map((m) => [m.name, m.federation, m.venueCity, m.sourceName])).toEqual([
      ['Open', 'USAW', 'Columbus', undefined],
      ['Open (USAMW)', 'USAMW', 'Reno', undefined],
      ['Open (USAMW 2)', 'USAMW', 'Tampa', 'Open'],
    ]);
  });

  it('never takes a disambiguated meet for one the source calls by that name (#159)', async () => {
    const { ctx, rows } = fakeMutationCtx({
      meets: [
        { ...meetRow('Open'), updatedAt: 1 },
        { ...meetRow('Open (USAMW)', { federation: 'USAMW', venueCity: 'Tampa', sourceName: 'Open' }), updatedAt: 1 },
      ],
    });
    expect(await upsert(ctx, { rows: [meetRow('Open (USAMW)', { federation: 'USAMW', venueCity: 'Reno' })] })).toEqual([
      { wasInsert: true, wasChanged: true, storedAs: 'Open (USAMW) (USAMW)' },
    ]);
    expect(rows('meets').map((m) => [m.name, m.venueCity])).toEqual([
      ['Open', 'Columbus'],
      ['Open (USAMW)', 'Tampa'],
      ['Open (USAMW) (USAMW)', 'Reno'],
    ]);
  });

  it('keeps the stored zone for a row without one, stores a new one blank, and never completes it early', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 9, 13, 9));
    const withoutZone = (name: string): Row => {
      const { timeZone: _zone, ...row } = meetRow(name, { startDate: '2026-10-11', endDate: '2026-10-12' });
      return row;
    };
    const stored = { ...meetRow('LA Open', { timeZone: 'America/Los_Angeles', startDate: '2026-10-11', endDate: '2026-10-12', status: 'ongoing' }), updatedAt: 1 };
    const { ctx, rows } = fakeMutationCtx({ meets: [stored] });
    await upsert(ctx, { rows: [withoutZone('LA Open'), withoutZone('Toronto Open'), { ...withoutZone('Blank Open'), timeZone: ' ' }] });
    expect(rows('meets').map((m) => [m.name, m.timeZone, m.status])).toEqual([
      ['LA Open', 'America/Los_Angeles', 'completed'],
      ['Toronto Open', '', 'ongoing'],
      ['Blank Open', '', 'ongoing'],
    ]);
  });

  describe('Sport80 event ids (#252, #413)', () => {
    const NJ = '2026 New Jersey WSO Championship (NUQ)';
    const NJ_NEW = '2026 New Jersey State Championship (NUQ)';

    it('keeps a retitled meet as one meet under its stored name, with the new title as its source name, reported once', async () => {
      const { ctx, rows } = fakeMutationCtx({ meets: [{ ...meetRow(NJ, { sourceId: '14836' }), updatedAt: 1 }] });
      expect(await upsert(ctx, { rows: [meetRow(NJ_NEW, { sourceId: '14836' })] })).toEqual([
        { wasInsert: false, wasChanged: true, storedAs: NJ, retitledFrom: NJ },
      ]);
      expect(await upsert(ctx, { rows: [meetRow(NJ_NEW, { sourceId: '14836' })] })).toEqual([{ wasInsert: false, wasChanged: false, storedAs: NJ }]);
      expect(rows('meets').map((m) => [m.name, m.sourceName, m.sourceId])).toEqual([[NJ, NJ_NEW, '14836']]);
      expect(rows('view_hints').map((h) => `${h.kind}:${h.key}`)).toEqual([`meet:${NJ}`]);
      expect(await upsert(ctx, { rows: [meetRow(NJ, { sourceId: '14836' })] })).toEqual([{ wasInsert: false, wasChanged: true, retitledFrom: NJ_NEW }]);
      expect(rows('meets').map((m) => [m.name, m.sourceName])).toEqual([[NJ, undefined]]);
    });

    it('gives a meet found by name its event id without invalidating its views, then follows it through a retitle', async () => {
      const { ctx, rows } = fakeMutationCtx({ meets: [{ ...meetRow(NJ), updatedAt: 1 }] });
      expect(await upsert(ctx, { rows: [meetRow(NJ, { sourceId: '14836' })] })).toEqual([{ wasInsert: false, wasChanged: false }]);
      expect(rows('meets')).toEqual([expect.objectContaining({ name: NJ, sourceId: '14836', updatedAt: 1 })]);
      expect(rows('view_hints')).toEqual([]);
      await upsert(ctx, { rows: [meetRow(NJ_NEW, { sourceId: '14836' })] });
      expect(rows('meets').map((m) => [m.name, m.sourceName])).toEqual([[NJ, NJ_NEW]]);
    });

    it('never takes a meet of the same name that Sport80 knows by another id: that is another event', async () => {
      const { ctx, rows } = fakeMutationCtx({ meets: [{ ...meetRow('Halloweenie', { startDate: '2025-10-25', endDate: '2025-10-25', status: 'completed', sourceId: '13000' }), updatedAt: 1 }] });
      expect(await upsert(ctx, { rows: [meetRow('Halloweenie', { sourceId: '15060' })] })).toEqual([
        { wasInsert: true, wasChanged: true, storedAs: 'Halloweenie (USAW)' },
      ]);
      expect(rows('meets').map((m) => [m.name, m.startDate, m.sourceId, m.sourceName])).toEqual([
        ['Halloweenie', '2025-10-25', '13000', undefined],
        ['Halloweenie (USAW)', '2026-11-07', '15060', 'Halloweenie'],
      ]);
    });

    describe("next year's edition of a finished meet with the same title (#878)", () => {
      const TITLE = 'River City Nationals Qualifier';
      const finished = (extra: Row = {}): Row => ({ ...meetRow(TITLE, { startDate: '2025-11-08', endDate: '2025-11-09', status: 'completed', ...extra }), updatedAt: 1 });
      const stored = (rows: (table: string) => Row[]) => rows('meets').map((m) => [m.name, m.startDate, m.status, m.sourceId, m.sourceName]);

      it('is stored as a meet of its own, once, and leaves the finished one as it was', async () => {
        const { ctx, rows } = fakeMutationCtx({ meets: [finished()] });
        const next = { rows: [meetRow(TITLE, { sourceId: '16001' })] };
        expect(await upsert(ctx, next)).toEqual([{ wasInsert: true, wasChanged: true, storedAs: `${TITLE} (USAW)` }]);
        expect(await upsert(ctx, next)).toEqual([{ wasInsert: false, wasChanged: false, storedAs: `${TITLE} (USAW)` }]);
        expect(stored(rows)).toEqual([
          [TITLE, '2025-11-08', 'completed', undefined, undefined],
          [`${TITLE} (USAW)`, '2026-11-07', 'upcoming', '16001', TITLE],
        ]);
      });

      it('is found again without an event id, and the edition after it gets the next free name', async () => {
        const { ctx, rows } = fakeMutationCtx({ meets: [finished()] });
        await upsert(ctx, { rows: [meetRow(TITLE)] });
        expect(await upsert(ctx, { rows: [meetRow(TITLE)] })).toEqual([{ wasInsert: false, wasChanged: false, storedAs: `${TITLE} (USAW)` }]);
        jest.spyOn(Date, 'now').mockReturnValue(Date.UTC(2027, 9, 12, 16));
        await upsert(ctx, { rows: [meetRow(TITLE)] });
        const third = { rows: [meetRow(TITLE, { startDate: '2027-11-06', endDate: '2027-11-07' })] };
        expect(await upsert(ctx, third)).toEqual([{ wasInsert: true, wasChanged: true, storedAs: `${TITLE} (USAW 2)` }]);
        expect(await upsert(ctx, third)).toEqual([{ wasInsert: false, wasChanged: false, storedAs: `${TITLE} (USAW 2)` }]);
        expect(rows('meets')).toHaveLength(3);
      });

      it('keeps its own row when it moves within the days of one edition of the finished one', async () => {
        const { ctx, rows } = fakeMutationCtx({ meets: [finished({ startDate: '2026-05-09', endDate: '2026-05-10' })] });
        await upsert(ctx, { rows: [meetRow(TITLE, { startDate: '2026-11-14', endDate: '2026-11-15' })] });
        await upsert(ctx, { rows: [meetRow(TITLE, { startDate: '2026-10-31', endDate: '2026-11-01' })] });
        expect(stored(rows)).toEqual([
          [TITLE, '2026-05-09', 'completed', undefined, undefined],
          [`${TITLE} (USAW)`, '2026-10-31', 'upcoming', undefined, TITLE],
        ]);
      });

      it.each([
        ['one still upcoming, however far it was postponed', { status: 'upcoming' }],
        ['one completed within the days of one edition', { startDate: '2026-05-12', endDate: '2026-05-12' }],
        ['one whose stored date is not a date', { startDate: 'TBD', endDate: 'TBD' }],
      ])('is not %s', async (_what, extra) => {
        const { ctx, rows } = fakeMutationCtx({ meets: [finished(extra)] });
        expect(await upsert(ctx, { rows: [meetRow(TITLE, { sourceId: '16001' })] })).toEqual([{ wasInsert: false, wasChanged: true }]);
        expect(rows('meets')).toHaveLength(1);
      });

      it('is not a finished meet whose title names its year', async () => {
        const { ctx, rows } = fakeMutationCtx({ meets: [{ ...finished(), name: `2026 ${TITLE}` }] });
        await upsert(ctx, { rows: [meetRow(`2026 ${TITLE}`)] });
        expect(rows('meets')).toHaveLength(1);
      });

      it('leaves the finished meet when its own event is listed with a far date under its id', async () => {
        const { ctx, rows } = fakeMutationCtx({ meets: [finished({ sourceId: '16001' })] });
        await upsert(ctx, { rows: [meetRow(TITLE, { sourceId: '16001' })] });
        expect(rows('meets')).toHaveLength(1);
      });
    });

    it('ties a stored meet to its event by hand, once', async () => {
      const setSourceId = handlerOf<{ name: string; sourceId: string }, { changed: boolean }>(setMeetSourceId);
      const { ctx, rows } = fakeMutationCtx({ meets: [{ ...meetRow(NJ), updatedAt: 1 }, { ...meetRow('Other', { sourceId: '7' }), updatedAt: 1 }] });
      await expect(setSourceId(ctx, { name: NJ, sourceId: 'abc' })).rejects.toThrow('not a Sport80 event id');
      await expect(setSourceId(ctx, { name: 'Nope', sourceId: '14836' })).rejects.toThrow('no meet named');
      await expect(setSourceId(ctx, { name: NJ, sourceId: '7' })).rejects.toThrow('already the meet "Other"');
      expect(await setSourceId(ctx, { name: NJ, sourceId: '14836' })).toEqual({ changed: true });
      expect(await setSourceId(ctx, { name: NJ, sourceId: '14836' })).toEqual({ changed: false });
      await upsert(ctx, { rows: [meetRow(NJ_NEW, { sourceId: '14836' })] });
      expect(rows('meets').map((m) => [m.name, m.sourceName])).toEqual([
        [NJ, NJ_NEW],
        ['Other', undefined],
      ]);
    });
  });

  it('treats a meet stored without a federation as USAW', async () => {
    const { federation: _f, ...legacy } = meetRow('Old Open');
    const { ctx, rows } = fakeMutationCtx({ meets: [{ ...legacy, updatedAt: 1 }] });
    expect(await upsert(ctx, { rows: [meetRow('Old Open')] })).toEqual([{ wasInsert: false, wasChanged: true }]);
    expect(rows('meets')).toHaveLength(1);
  });

  describe('USA Masters events', () => {
    const sync = handlerOf<{ events: Row[]; undated?: Row[] }, Record<string, string[]>>(syncUsamwEvents);
    const event = (name: string, extra: Row = {}): Row => ({
      name,
      startDate: '2027-04-10',
      endDate: '2027-04-12',
      venueName: 'Arena',
      venueCity: 'Reno',
      venueState: 'NV',
      timeZone: 'America/Los_Angeles',
      ...extra,
    });

    it('matches a stored meet by name even when its dates fall before the payload (#134)', async () => {
      const stored = { ...meetRow('2027 USA Masters Nationals', { federation: 'USAMW', startDate: '2026-04-10', endDate: '2026-04-12', status: 'completed' }), updatedAt: 1 };
      const { ctx, rows } = fakeMutationCtx({ meets: [stored] });
      const outcome = await sync(ctx, { events: [event('2027 USA Masters Nationals')] });
      expect(outcome.inserted).toEqual([]);
      expect(outcome.updated).toHaveLength(1);
      expect(rows('meets')).toEqual([expect.objectContaining({ name: '2027 USA Masters Nationals', startDate: '2027-04-10', status: 'completed', venueCity: 'Reno' })]);
    });

    it("inserts a new event under a disambiguated name when another federation's meet has its name (#159)", async () => {
      const { ctx, rows } = fakeMutationCtx({ meets: [{ ...meetRow('Spring Classic'), updatedAt: 1 }] });
      expect(await sync(ctx, { events: [event('Spring Classic')] })).toMatchObject({
        inserted: ['Spring Classic (USAMW)'],
        renamed: ['Spring Classic (USAMW)'],
        renamedEvents: [{ event: 'Spring Classic', storedAs: 'Spring Classic (USAMW)' }],
      });
      expect(await sync(ctx, { events: [event('Spring Classic')] })).toMatchObject({ unchanged: ['Spring Classic (USAMW)'], renamed: [] });
      expect(rows('meets').map((m) => [m.name, m.federation, m.sourceName])).toEqual([
        ['Spring Classic', 'USAW', undefined],
        ['Spring Classic (USAMW)', 'USAMW', 'Spring Classic'],
      ]);
    });

    describe("next year's edition of a finished event with the same title (#878)", () => {
      const TITLE = 'River City Masters';
      const in2028 = event(TITLE, { startDate: '2028-04-08', endDate: '2028-04-10' });
      const finished = (extra: Row = {}): Row => ({
        ...meetRow(TITLE, { federation: 'USAMW', startDate: '2027-04-10', endDate: '2027-04-12', venueCity: 'Reno', venueState: 'NV', status: 'completed', ...extra }),
        updatedAt: 1,
      });
      beforeEach(() => jest.spyOn(Date, 'now').mockReturnValue(Date.UTC(2027, 11, 1, 16)));

      it('is stored as a meet of its own, reported once, and found by the next sync', async () => {
        const { ctx, rows } = fakeMutationCtx({ meets: [finished()] });
        expect(await sync(ctx, { events: [in2028] })).toMatchObject({
          inserted: [`${TITLE} (USAMW)`],
          renamedEvents: [{ event: TITLE, storedAs: `${TITLE} (USAMW)` }],
          updated: [],
        });
        expect(await sync(ctx, { events: [in2028] })).toMatchObject({ inserted: [], updated: [], renamedEvents: [], unchanged: [`${TITLE} (USAMW)`] });
        expect(rows('meets').map((m) => [m.name, m.startDate, m.status, m.sourceName])).toEqual([
          [TITLE, '2027-04-10', 'completed', undefined],
          [`${TITLE} (USAMW)`, '2028-04-08', 'upcoming', TITLE],
        ]);
      });

      it.each([
        ['after', (events: Row[]) => events],
        ['before', (events: Row[]) => events.toReversed()],
      ])('is told apart while the page still lists the finished one %s it, spelled in another case', async (_where, ordered) => {
        const { ctx, rows } = fakeMutationCtx({ meets: [finished({ name: TITLE.toUpperCase() })] });
        const events = ordered([in2028, event(TITLE, { startDate: '2027-04-10', endDate: '2027-04-12' })]);
        await sync(ctx, { events });
        expect((await sync(ctx, { events })).inserted).toEqual([]);
        expect(rows('meets').map((m) => [m.name, m.startDate, m.status])).toEqual([
          [TITLE.toUpperCase(), '2027-04-10', 'completed'],
          [TITLE, '2028-04-08', 'upcoming'],
        ]);
      });

      it('gets a free name of its own when two later editions are listed at once', async () => {
        const { ctx, rows } = fakeMutationCtx({ meets: [finished()] });
        const events = [in2028, event(TITLE, { startDate: '2029-04-07', endDate: '2029-04-09' })];
        await sync(ctx, { events });
        expect((await sync(ctx, { events })).inserted).toEqual([]);
        expect(rows('meets').map((m) => [m.name, m.startDate])).toEqual([
          [TITLE, '2027-04-10'],
          [`${TITLE} (USAMW)`, '2028-04-08'],
          [`${TITLE} (USAMW 2)`, '2029-04-07'],
        ]);
      });

      const on = (startDate: string, title = TITLE) => event(title, { startDate, endDate: startDate });
      const listing = (rows: (table: string) => Row[]) => rows('meets').map((m) => [m.name, m.startDate, m.status]);

      it('keeps its own row when the page moves it within the days of one edition of the finished one', async () => {
        const { ctx, rows } = fakeMutationCtx({ meets: [finished({ startDate: '2027-10-09', endDate: '2027-10-10' })] });
        await sync(ctx, { events: [on('2028-04-08')] });
        expect(await sync(ctx, { events: [on('2028-04-01')] })).toMatchObject({ inserted: [], updated: [expect.stringContaining(`${TITLE} (USAMW) (startDate`)] });
        expect(listing(rows)).toEqual([
          [TITLE, '2027-10-09', 'completed'],
          [`${TITLE} (USAMW)`, '2028-04-01', 'upcoming'],
        ]);
      });

      it.each([
        ['one of two later editions moves', ['2028-04-08', '2029-04-07'], ['2028-04-08', '2029-04-21'], ['2028-04-08', '2029-04-21']],
        ['a later edition is listed before it', ['2028-04-08'], ['2029-04-07', '2028-04-08'], ['2028-04-08', '2029-04-07']],
      ])('keeps its own row when %s', async (_what, first, then, expected) => {
        const { ctx, rows } = fakeMutationCtx({ meets: [finished()] });
        await sync(ctx, { events: first.map((date) => on(date)) });
        await sync(ctx, { events: then.map((date) => on(date)) });
        expect(listing(rows)).toEqual([
          [TITLE, '2027-04-10', 'completed'],
          [`${TITLE} (USAMW)`, expected[0], 'upcoming'],
          [`${TITLE} (USAMW 2)`, expected[1], 'upcoming'],
        ]);
      });

      it('keeps its own row when the page moves it nearer the finished one', async () => {
        const { ctx, rows } = fakeMutationCtx({ meets: [finished({ startDate: '2027-10-09', endDate: '2027-10-10' })] });
        await sync(ctx, { events: [on('2028-04-16')] });
        await sync(ctx, { events: [on('2028-01-08')] });
        expect(listing(rows)).toEqual([
          [TITLE, '2027-10-09', 'completed'],
          [`${TITLE} (USAMW)`, '2028-01-08', 'upcoming'],
        ]);
      });

      it('leaves the edition after it alone when a completed row already holds the listed date', async () => {
        const later = { ...finished({ name: `${TITLE} (USAMW)`, startDate: '2029-01-06', endDate: '2029-01-06', status: 'upcoming' }), sourceName: TITLE };
        const { ctx, rows } = fakeMutationCtx({ meets: [finished({ startDate: '2028-01-08', endDate: '2028-01-08' }), later] });
        expect(await sync(ctx, { events: [on('2028-01-08')] })).toMatchObject({ inserted: [] });
        expect(rows('meets').map((m) => m.startDate)).toEqual(['2028-01-08', '2029-01-06']);
      });

      it('leaves two events of one title, new on the page together, a name each', async () => {
        const { ctx, rows } = fakeMutationCtx();
        const events = [on('2028-04-08'), on('2028-10-14')];
        await sync(ctx, { events });
        expect(await sync(ctx, { events })).toMatchObject({ inserted: [], updated: [] });
        expect(listing(rows)).toEqual([
          [TITLE, '2028-04-08', 'upcoming'],
          [`${TITLE} (USAMW)`, '2028-10-14', 'upcoming'],
        ]);
      });

      it('leaves the finished one alone when a running event changes its dates to nearer it', async () => {
        jest.spyOn(Date, 'now').mockReturnValue(Date.UTC(2028, 3, 8, 20));
        const running = { ...finished({ name: `${TITLE} (USAMW)`, startDate: '2028-04-20', endDate: '2028-04-22', status: 'upcoming' }), sourceName: TITLE };
        const { ctx, rows } = fakeMutationCtx({ meets: [finished({ startDate: '2028-04-01', endDate: '2028-04-02' }), running] });
        await sync(ctx, { events: [event(TITLE, { startDate: '2028-04-07', endDate: '2028-04-09' })] });
        expect(listing(rows)).toEqual([
          [TITLE, '2028-04-01', 'completed'],
          [`${TITLE} (USAMW)`, '2028-04-07', 'ongoing'],
        ]);
      });

      it('is not an event postponed before it finished', async () => {
        const { ctx, rows } = fakeMutationCtx({ meets: [finished({ status: 'upcoming' })] });
        expect((await sync(ctx, { events: [in2028] })).inserted).toEqual([]);
        expect(rows('meets')).toEqual([expect.objectContaining({ name: TITLE, startDate: '2028-04-08', status: 'upcoming' })]);
      });
    });

    describe('an event whose dates the page misprints', () => {
      const stored = (name: string, startDate = '2027-04-10', extra: Row = {}): Row => ({
        ...meetRow(name, { federation: 'USAMW', startDate, endDate: startDate, venueCity: 'Reno', venueState: 'NV', ...extra }),
        updatedAt: 1,
      });
      const on = (name: string, startDate: string) => event(name, { startDate, endDate: startDate, venueCity: 'Tulsa', venueState: 'OK' });
      const syncTwice = async (meets: Row[], page: { events: Row[]; undated: Row[] }) => {
        const { ctx, rows } = fakeMutationCtx({ meets });
        await sync(ctx, page);
        expect(await sync(ctx, page)).toMatchObject({ inserted: [], updated: [] });
        return rows('meets').map((m) => [m.name, m.startDate, m.venueCity]);
      };
      beforeEach(() => jest.spyOn(Date, 'now').mockReturnValue(Date.UTC(2027, 0, 5, 16)));

      it.each([
        ['its own title', stored('2027 A MASTERS')],
        ['another name', stored('2027 A Masters (USAMW)', '2027-04-10', { sourceName: '2027 A Masters' })],
      ])('keeps its meet, stored under %s, from an event on the same days', async (_how, meet) => {
        expect(await syncTwice([meet], { events: [on('2027 B Masters', '2027-04-10')], undated: [{ name: '2027 A Masters' }] })).toEqual([
          [meet.name, '2027-04-10', 'Reno'],
          ['2027 B Masters', '2027-04-10', 'Tulsa'],
        ]);
      });

      it.each([
        ['with its year', [{ name: 'A Masters', year: 2027 }]],
        ['with no year', [{ name: 'A Masters' }]],
      ])('keeps its meet from the next edition of its title, listed %s', async (_how, undated) => {
        expect(await syncTwice([stored('A Masters')], { events: [on('A Masters', '2028-04-08')], undated })).toEqual([
          ['A Masters', '2027-04-10', 'Reno'],
          ['A Masters (USAMW)', '2028-04-08', 'Tulsa'],
        ]);
      });

      it('keeps its meet from an edition months later in the next year', async () => {
        expect(await syncTwice([stored('A Masters', '2027-10-09')], { events: [on('A Masters', '2028-01-08')], undated: [{ name: 'A Masters', year: 2027 }] })).toEqual([
          ['A Masters', '2027-10-09', 'Reno'],
          ['A Masters (USAMW)', '2028-01-08', 'Tulsa'],
        ]);
      });

      describe('and whose meet is stored under a title of our own (#921)', () => {
        const ours = stored('HC Masters');
        const onItsDays = on('B Masters', '2027-04-10');
        const syncNightly = async (meets: Row[], undated: Row[], alsoListed: Row[] = []) => {
          const { ctx, rows } = fakeMutationCtx({ meets });
          const page = { events: [onItsDays, ...alsoListed], undated };
          const outcome = await sync(ctx, page);
          const listed = () => rows('meets').map((m) => [m.name, m.startDate, m.venueCity]);
          const afterTheFirstNight = listed();
          const laterNights = [await sync(ctx, page), await sync(ctx, page)];
          expect(laterNights).toMatchObject(laterNights.map(() => ({ inserted: [], updated: [], ambiguousEvents: outcome.ambiguousEvents })));
          expect(listed()).toEqual(afterTheFirstNight);
          return { outcome, listed: afterTheFirstNight };
        };

        it.each([
          ['its year', { name: 'Howard Cohen Masters', year: 2027 }],
          ['its year in its title', { name: '2027 Howard Cohen Masters' }],
          ['no year', { name: 'Howard Cohen Masters' }],
        ])('keeps the meet from an event on the same days, and names both, when it names %s', async (_how, undated) => {
          const { outcome, listed } = await syncNightly([ours], [undated]);
          expect(listed).toEqual([['HC Masters', '2027-04-10', 'Reno']]);
          expect(outcome).toMatchObject({ inserted: [], updated: [], ambiguousEvents: [{ event: 'B Masters', meets: ['HC Masters'] }] });
        });

        it.each([
          ['nothing is misprinted', [ours], []],
          ['the misprinted event has a meet of its own', [ours, stored('C Masters', '2027-06-05')], [{ name: 'C Masters', year: 2027 }]],
          ['the meet of the misprinted event is already over', [ours, stored('C Masters', '2027-01-02', { status: 'completed' })], [{ name: 'C Masters' }]],
          ['the misprinted event names its year in its title, and its meet is months away', [ours, stored('2027 C Masters', '2027-11-20')], [{ name: '2027 C Masters' }]],
          ['the misprinted event is in another year', [ours], [{ name: 'C Masters', year: 2028 }]],
          ['the misprinted event names another year in its title', [ours], [{ name: '2028 C Masters' }]],
          [
            'the misprinted event has a meet of its own beside a dated edition',
            [ours, stored('C Masters', '2027-06-05'), stored('C Masters (USAMW)', '2027-11-20', { sourceName: 'C Masters', venueCity: 'Tulsa', venueState: 'OK' })],
            [{ name: 'C Masters', year: 2027 }],
            [on('C Masters', '2027-11-20')],
          ],
          ['the page lists that event with its dates too', [ours], [{ name: 'B Masters', year: 2027 }]],
        ])('still takes a retitled event on its days when %s', async (_when, meets, undated, alsoListed: Row[] = []) => {
          const { outcome, listed } = await syncNightly(meets, undated, alsoListed);
          expect(outcome).toMatchObject({ inserted: [], ambiguousEvents: [] });
          expect(listed[0]).toEqual(['HC Masters', '2027-04-10', 'Tulsa']);
        });

        it.each(['2026-04-11', '2026-10-10'])("is not fooled by last year's edition of %s, stored under the page's title", async (startDate) => {
          const lastYear = stored('Howard Cohen Masters', startDate, { status: 'completed' });
          const { outcome, listed } = await syncNightly([lastYear, ours], [{ name: 'Howard Cohen Masters' }]);
          expect(listed).toContainEqual(['HC Masters', '2027-04-10', 'Reno']);
          expect(outcome).toMatchObject({ updated: [], ambiguousEvents: [{ event: 'B Masters', meets: ['HC Masters'] }] });
        });

        it.each([
          ['the next year', '2028-04-08', { name: 'Howard Cohen Masters' }],
          ['later that year', '2027-10-09', { name: 'Howard Cohen Masters', year: 2027 }],
        ])('is not fooled by an edition the page dates %s', async (_when, startDate, undated) => {
          const { outcome, listed } = await syncNightly([ours], [undated], [on('Howard Cohen Masters', startDate)]);
          expect(listed).toContainEqual(['HC Masters', '2027-04-10', 'Reno']);
          expect(outcome).toMatchObject({ updated: [], ambiguousEvents: [{ event: 'B Masters', meets: ['HC Masters'] }] });
        });

        it.each([
          ['an edition too far off to be the misprinted one is stored', [stored('Howard Cohen Masters', '2027-11-20'), ours], [{ name: 'Howard Cohen Masters', year: 2027 }]],
          ['that edition is misprinted with no year', [stored('Howard Cohen Masters', '2027-11-20'), ours], [{ name: 'Howard Cohen Masters' }]],
        ])('keeps the meet when %s', async (_when, meets, undated) => {
          const { outcome, listed } = await syncNightly(meets, undated);
          expect(listed).toContainEqual(['HC Masters', '2027-04-10', 'Reno']);
          expect(outcome).toMatchObject({ updated: [], ambiguousEvents: [{ event: 'B Masters', meets: ['HC Masters'] }] });
        });

        const inReno = (name: string) => ({ ...on(name, '2027-04-10'), venueCity: 'RENO', venueState: 'NV' });
        const eitherOrder = (one: Row, other: Row): [string, Row[]][] => [
          ['first', [one, other]],
          ['last', [other, one]],
        ];

        it.each(eitherOrder(inReno('Howard Cohen Masters'), onItsDays))('gives the meet back to its event, listed %s, the night the page corrects its dates', async (_where, corrected) => {
          const { ctx, rows } = fakeMutationCtx({ meets: [ours] });
          await sync(ctx, { events: [onItsDays], undated: [{ name: 'Howard Cohen Masters' }] });
          expect(await sync(ctx, { events: corrected })).toMatchObject({ inserted: ['B Masters'], ambiguousEvents: [] });
          expect(await sync(ctx, { events: corrected })).toMatchObject({ inserted: [], updated: [], ambiguousEvents: [] });
          expect(rows('meets').map((m) => [m.name, m.venueCity])).toEqual([
            ['HC Masters', 'RENO'],
            ['B Masters', 'Tulsa'],
          ]);
        });

        it.each([
          ['neither has its city', [on('Howard Cohen Masters', '2027-04-10'), onItsDays]],
          ['both have its city', [inReno('Howard Cohen Masters'), inReno('B Masters')]],
          ['the city of one is unknown', [{ ...inReno('Howard Cohen Masters'), venueCity: 'TBD', venueState: 'TBD' }, inReno('B Masters')]],
          ['the other one in its city has its exact days', [{ ...inReno('Howard Cohen Masters'), endDate: '2027-04-11' }, inReno('B Masters')]],
          ['the other one is in a city of that name in another state', [{ ...inReno('Howard Cohen Masters'), endDate: '2027-04-11' }, { ...inReno('B Masters'), venueState: 'TX' }]],
        ])('leaves the meet alone and names both events when %s', async (_when, events) => {
          const { ctx, rows } = fakeMutationCtx({ meets: [ours] });
          const both = [
            { event: 'Howard Cohen Masters', meets: ['HC Masters'] },
            { event: 'B Masters', meets: ['HC Masters'] },
          ];
          expect(await sync(ctx, { events })).toMatchObject({ inserted: [], updated: [], ambiguousEvents: both });
          expect(rows('meets').map((m) => [m.name, m.venueCity])).toEqual([['HC Masters', 'Reno']]);
        });

        it('stores an event on days no meet has', async () => {
          const { outcome } = await syncNightly([stored('HC Masters', '2027-06-05')], [{ name: 'Howard Cohen Masters' }]);
          expect(outcome).toMatchObject({ inserted: ['B Masters'], ambiguousEvents: [] });
        });
      });

      it.each([
        ['another year', [{ name: 'A Masters', year: 2028 }]],
        ['the same year', [{ name: 'A Masters', year: 2027 }]],
        ['no year', [{ name: 'A Masters' }]],
      ])('leaves a dated event of its title its own meet when it names %s', async (_how, undated) => {
        expect(await syncTwice([stored('A Masters')], { events: [on('A Masters', '2027-04-17')], undated })).toEqual([['A Masters', '2027-04-17', 'Tulsa']]);
      });
    });

    it('takes an event with no time zone (a meet in Canada or Mexico)', () => {
      type Field = { fieldType: { type: string; value?: unknown }; optional: boolean };
      const args = JSON.parse((syncUsamwEvents as unknown as { exportArgs(): string }).exportArgs()) as { value: { events: Field } };
      const eventFields = (args.value.events.fieldType.value as { value: Record<string, Field> }).value;
      expect(eventFields.timeZone?.optional).toBe(true);
      expect(eventFields.name?.optional).toBe(false);
    });

    it('stores a new event without a zone blank, and keeps or clears a stored zone by where the event is', async () => {
      jest.spyOn(Date, 'now').mockReturnValue(Date.UTC(2027, 3, 13, 3));
      const { timeZone: _zone, ...toronto } = event('Canadian Masters Open', { venueCity: 'Toronto', venueState: 'Canada' });
      const masters = (name: string) => ({ ...meetRow(name, { federation: 'USAMW', startDate: '2027-04-10', endDate: '2027-04-12', venueCity: 'Reno', venueState: 'NV', timeZone: 'America/Los_Angeles' }), updatedAt: 1 });
      const { ctx, rows } = fakeMutationCtx({ meets: [masters('Same State'), masters('Moved Abroad')] });
      const outcome = await sync(ctx, {
        events: [
          toronto,
          event('Same State', { venueCity: 'Las Vegas', timeZone: '' }),
          { ...toronto, name: 'Moved Abroad', venueCity: 'Monterrey', venueState: 'Mexico' },
        ],
      });
      expect(outcome.inserted).toEqual(['Canadian Masters Open']);
      expect(rows('meets').map((m) => [m.name, m.venueState, m.timeZone, m.status])).toEqual([
        ['Same State', 'NV', 'America/Los_Angeles', 'ongoing'],
        ['Moved Abroad', 'Mexico', '', 'ongoing'],
        ['Canadian Masters Open', 'Canada', '', 'ongoing'],
      ]);
    });

    describe('the American Masters as the page showed it on December 2, 2026', () => {
      const page = readFileSync(join(__dirname, 'scrapers/fixtures/usamw-american-masters-20261202.html'), 'utf8');
      const stored = (extra: Row): Row => ({ ...meetRow('2026 HC American Masters', { federation: 'USAMW', startDate: '2026-12-02', endDate: '2026-12-06', status: 'ongoing', ...extra }), updatedAt: 1 });
      const corrected = { venueName: 'Valley Forge Resort & Casino', venueStreet: '', venueCity: 'Valley Forge', venueState: 'PA', venueZip: 'Unknown', timeZone: 'America/New_York' };
      const misread = { venueName: 'NO REFUNDS or Entry transfers!', venueStreet: 'TBD', venueCity: 'Valley Forge Resort & Casino', venueState: 'Valley Forge Resort & Casino', venueZip: 'TBD', timeZone: '' };
      beforeEach(() => {
        jest.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 4, 5, 35));
      });

      it('leaves the corrected meet as it is', async () => {
        const { ctx, rows } = fakeMutationCtx({ meets: [stored(corrected)] });
        expect(await sync(ctx, parseUsamwEvents(page))).toMatchObject({ unchanged: ['2026 HC American Masters'], updated: [], inserted: [] });
        expect(rows('meets')).toEqual([expect.objectContaining({ name: '2026 HC American Masters', ...corrected, status: 'ongoing' })]);
      });

      it('repairs the misread meet, keeps its name and invents no street', async () => {
        const { ctx, rows } = fakeMutationCtx({ meets: [stored(misread)] });
        expect((await sync(ctx, parseUsamwEvents(page))).updated).toHaveLength(1);
        expect(rows('meets')).toEqual([
          expect.objectContaining({ name: '2026 HC American Masters', startDate: '2026-12-02', endDate: '2026-12-06', ...corrected, venueStreet: 'TBD', venueZip: 'TBD', status: 'ongoing' }),
        ]);
      });
    });

    it('falls back to the one overlapping meet, and reports two as ambiguous', async () => {
      const masters = (name: string) => ({ ...meetRow(name, { federation: 'USAMW', startDate: '2027-04-11', endDate: '2027-04-11' }), updatedAt: 1 });
      const one = fakeMutationCtx({ meets: [masters('Nationals')] });
      expect((await sync(one.ctx, { events: [event('National Masters')] })).updated).toHaveLength(1);
      const two = fakeMutationCtx({ meets: [masters('A'), masters('B')] });
      expect(await sync(two.ctx, { events: [event('National Masters')] })).toMatchObject({
        ambiguous: ['National Masters: A / B'],
        ambiguousEvents: [{ event: 'National Masters', meets: ['A', 'B'] }],
      });
    });
  });

  describe('hourly statuses (#158, #160)', () => {
    const update = handlerOf<Record<string, never>, number>(updateMeetStatuses);

    it("moves meets to ongoing and completed on each meet's own calendar, and never reopens a completed one", async () => {
      jest.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 9, 13, 3));
      const { ctx, rows } = fakeMutationCtx({
        meets: [
          { ...meetRow('LA ends today', { timeZone: 'America/Los_Angeles', startDate: '2026-10-11', endDate: '2026-10-12', status: 'ongoing' }), updatedAt: 1 },
          { ...meetRow('London ended', { timeZone: 'Europe/London', startDate: '2026-10-11', endDate: '2026-10-12', status: 'ongoing' }), updatedAt: 1 },
          { ...meetRow('Starts today', { startDate: '2026-10-12', endDate: '2026-10-13' }), updatedAt: 1 },
          { ...meetRow('Completed by hand', { status: 'completed' }), updatedAt: 1 },
          { ...meetRow('Ongoing, moved later', { status: 'ongoing' }), updatedAt: 1 },
          { ...meetRow('Long done', { startDate: '2025-01-01', endDate: '2025-01-02', status: 'completed' }), updatedAt: 1 },
          { ...meetRow('Unpadded', { startDate: '2026-9-24', endDate: '2026-9-25' }), updatedAt: 1 },
        ],
      });
      expect(await update(ctx, {})).toBe(4);
      expect(rows('meets').map((m) => [m.name, m.status])).toEqual([
        ['LA ends today', 'ongoing'],
        ['London ended', 'completed'],
        ['Starts today', 'ongoing'],
        ['Completed by hand', 'completed'],
        ['Ongoing, moved later', 'upcoming'],
        ['Long done', 'completed'],
        ['Unpadded', 'completed'],
      ]);
      expect(rows('view_hints').map((h) => h.key).sort()).toEqual(['London ended', 'Ongoing, moved later', 'Starts today', 'Unpadded']);
      expect(await update(ctx, {})).toBe(0);
    });

    it('never moves a meet with no zone, or an unreadable one, before UTC-12 does', async () => {
      const zoneless = (name: string, timeZone: string, extra: Row) => ({ ...meetRow(name, { timeZone, ...extra }), updatedAt: 1 });
      const { ctx, rows } = fakeMutationCtx({
        meets: [
          zoneless('Blank ends', '', { startDate: '2026-10-11', endDate: '2026-10-12', status: 'ongoing' }),
          zoneless('Unreadable ends', 'Not/AZone', { startDate: '2026-10-11', endDate: '2026-10-12', status: 'ongoing' }),
          zoneless('Blank starts', '', { startDate: '2026-10-13', endDate: '2026-10-14' }),
        ],
      });
      jest.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 9, 13, 3));
      expect(await update(ctx, {})).toBe(0);
      jest.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 9, 13, 12));
      expect(await update(ctx, {})).toBe(3);
      expect(rows('meets').map((m) => [m.name, m.status])).toEqual([
        ['Blank ends', 'completed'],
        ['Unreadable ends', 'completed'],
        ['Blank starts', 'ongoing'],
      ]);
    });
  });
});

const athlete = (name: string, extra: Row = {}): Row => ({
  memberId: '1',
  name,
  age: 30,
  club: 'Club',
  gender: 'Female',
  weightClass: '64',
  entryTotal: 150,
  meet: 'Meet',
  adaptive: false,
  ...extra,
});

describe('athletes and schedules', () => {
  it('matches an entry to an athlete stored with the old gender spelling, and stores the canonical one (#165)', async () => {
    const upsert = handlerOf<{ meet: string; rows: Row[] }, Record<string, number>>(upsertEntryAthletes);
    const { adaptive: _a, ...entry } = athlete('No Id', { memberId: 'noid:no-id', gender: 'female', entryTotal: 160 });
    const { ctx, rows } = fakeMutationCtx({ athletes: [athlete('No Id', { memberId: 'noid:no-id', gender: 'Female' })] });
    expect(await upsert(ctx, { meet: 'Meet', rows: [entry] })).toMatchObject({ updated: 1, inserted: 0 });
    expect(rows('athletes')).toEqual([expect.objectContaining({ gender: 'Women', entryTotal: 160 })]);
  });

  it('refuses an empty start list or schedule unless asked to clear it (#135)', async () => {
    const replaceAthletes = handlerOf<{ meet: string; rows: Row[]; allowEmpty?: boolean }, unknown>(replaceMeetAthletes);
    const replaceSchedule = handlerOf<{ meet: string; rows: Row[]; allowEmpty?: boolean }, unknown>(replaceMeetSchedule);
    const schedule = { date: '2026-11-07', sessionId: 1, startTime: '09:00', weighInTime: '07:00', platform: 'Red', weightClass: '64', meet: 'Meet' };
    const { ctx, rows } = fakeMutationCtx({ athletes: [athlete('Ann Lee')], session_schedule: [schedule] });
    await expect(replaceAthletes(ctx, { meet: 'Meet', rows: [] })).rejects.toThrow("refusing to replace Meet's start list with an empty payload");
    await expect(replaceSchedule(ctx, { meet: 'Meet', rows: [] })).rejects.toThrow("refusing to replace Meet's schedule with an empty payload");
    expect(rows('athletes')).toHaveLength(1);
    expect(rows('session_schedule')).toHaveLength(1);
    expect(await replaceAthletes(ctx, { meet: 'Meet', rows: [], allowEmpty: true })).toEqual({ deleted: 1, inserted: 0 });
    expect(await replaceSchedule(ctx, { meet: 'Meet', rows: [], allowEmpty: true })).toEqual({ deleted: 1, inserted: 0 });
  });
});

describe('reference writers', () => {
  describe('a stored class spelled in an older way is the same class (#573)', () => {
    const oldSpelling = (weightClass: string) => ({ wso: 'Florida', ageCategory: 'senior', gender: 'Male', weightClass, snatchRecord: 80 });
    const sent = (weightClass: string) => ({ wso: 'Florida', ageCategory: 'Senior', gender: 'Men', weightClass, snatchRecord: 80 });
    const replaceWso = handlerOf<{ wso: string; rows: Row[]; allowShrink?: boolean }, Record<string, number>>(replaceWsoRecordSet);
    const classes = Array.from({ length: 30 }, (_, i) => String(50 + i));

    it('rewrites a WSO record stored as "senior" in place instead of deleting it and inserting a copy', async () => {
      const { ctx, rows, docs } = fakeMutationCtx({ wso_records: [oldSpelling('89')] });
      const storedId = itemAt(docs('wso_records'), 0)._id;
      expect(rows('wso_records')).toEqual([oldSpelling('89')]);
      expect(await replaceWso(ctx, { wso: 'Florida', rows: [sent('89')] })).toEqual({ inserted: 0, updated: 1, deleted: 0, unchanged: 0 });
      expect(rows('wso_records')).toEqual([sent('89')]);
      expect(docs('wso_records').map((doc) => doc._id)).toEqual([storedId]);
    });

    it('does not count WSO classes stored as "senior" as dropped, so a full sync of them is not refused', async () => {
      const { ctx, rows } = fakeMutationCtx({ wso_records: classes.map(oldSpelling) });
      expect(await replaceWso(ctx, { wso: 'Florida', rows: classes.map(sent) })).toEqual({ inserted: 0, updated: 30, deleted: 0, unchanged: 0 });
      expect(new Set(rows('wso_records').map((row) => row.ageCategory))).toEqual(new Set(['Senior']));
    });

    it('rewrites a record of a record type stored as "senior" in place', async () => {
      const replaceRecords = handlerOf<{ recordType: string; rows: Row[] }, Record<string, unknown>>(replaceRecordSet);
      const stored = { recordType: 'IWF', ageCategory: 'senior', gender: 'Male', weightClass: '89kg', snatchRecord: 180, cjRecord: 220, totalRecord: 400 };
      const { ctx, rows, docs } = fakeMutationCtx({ records: [stored] });
      const storedId = itemAt(docs('records'), 0)._id;
      expect(await replaceRecords(ctx, { recordType: 'IWF', rows: [{ ...stored, ageCategory: 'Senior', gender: 'Men' }] })).toEqual({ inserted: 0, updated: 1, deleted: 0, unchanged: 0, changes: [] });
      expect(rows('records')).toEqual([{ ...stored, ageCategory: 'Senior', gender: 'Men' }]);
      expect(docs('records').map((doc) => doc._id)).toEqual([storedId]);
    });

    it('keeps one of two stored rows that are one class under two spellings', async () => {
      const { ctx, rows } = fakeMutationCtx({ wso_records: [oldSpelling('89'), sent('89')] });
      expect(await replaceWso(ctx, { wso: 'Florida', rows: [sent('89')] })).toEqual({ inserted: 0, updated: 1, deleted: 1, unchanged: 0 });
      expect(rows('wso_records')).toEqual([sent('89')]);
    });
  });

  it('does not prune an intl rankings group stored as Male', async () => {
    const prune = handlerOf<{ groups: Row[] }, { deleted: number }>(deleteMissingIntlRankingGroups);
    const { ctx } = fakeMutationCtx({ intl_rankings: [{ meet: 'Worlds', gender: 'Male', ageCategory: 'Senior', ranking: 1, name: 'A' }] });
    expect(await prune(ctx, { groups: [{ meet: 'Worlds', gender: 'Men', ageCategory: 'Senior' }] })).toMatchObject({ deleted: 0 });
  });
});

describe('qualifying totals writer (#135)', () => {
  const replace = handlerOf<{ eventName: string; rows: Row[] }, Record<string, number>>(replaceQualifyingTotalSet);
  const total = (weightClass: string, qualifyingTotal: number, extra: Row = {}) => ({ ageCategory: 'senior', gender: 'female', weightClass, qualifyingTotal, ...extra });

  it("stores one event's totals normalized, as an exact set", async () => {
    const { ctx, rows } = fakeMutationCtx({
      qualifying_totals: [
        { eventName: 'Nationals', ageCategory: 'Senior', gender: 'Female', weightClass: '64', qualifyingTotal: 180 },
        { eventName: 'Nationals', ageCategory: 'Senior', gender: 'Women', weightClass: '71', qualifyingTotal: 190 },
        { eventName: 'Other', ageCategory: 'Senior', gender: 'Women', weightClass: '71', qualifyingTotal: 150 },
      ],
    });
    expect(await replace(ctx, { eventName: 'Nationals', rows: [total('64', 185), total('76', 200)] })).toEqual({ inserted: 1, updated: 1, deleted: 1, unchanged: 0 });
    expect(rows('qualifying_totals')).toEqual([
      { eventName: 'Nationals', ageCategory: 'Senior', gender: 'Women', weightClass: '64', qualifyingTotal: 185 },
      { eventName: 'Other', ageCategory: 'Senior', gender: 'Women', weightClass: '71', qualifyingTotal: 150 },
      { eventName: 'Nationals', ageCategory: 'Senior', gender: 'Women', weightClass: '76', qualifyingTotal: 200 },
    ]);
    expect(await replace(ctx, { eventName: 'Nationals', rows: [total('64', 185), total('76', 200)] })).toEqual({ inserted: 0, updated: 0, deleted: 0, unchanged: 2 });
  });

  it('refuses an empty payload or a class twice', async () => {
    const { ctx } = fakeMutationCtx();
    await expect(replace(ctx, { eventName: 'Nationals', rows: [] })).rejects.toThrow('empty payload');
    await expect(replace(ctx, { eventName: 'Nationals', rows: [total('64', 1), total('64', 2, { gender: 'Women' })] })).rejects.toThrow('Duplicate');
  });

  const rename = handlerOf<{ from: string; to: string }, Record<string, number>>(renameQualifyingTotalSet);
  const remove = handlerOf<{ eventName: string }, Record<string, number>>(deleteQualifyingTotalSet);
  const stored = (eventName: string, weightClass: string) => ({ eventName, ageCategory: 'Senior', gender: 'Women', weightClass, qualifyingTotal: 150 });

  it("renames one event's totals and leaves the others", async () => {
    const { ctx, rows, scheduled } = fakeMutationCtx({
      qualifying_totals: [stored('Virus Series', '64'), stored('Virus Series', '71'), stored('Nationals', '71')],
    });
    expect(await rename(ctx, { from: 'Virus Series', to: '2026 Virus Series' })).toEqual({ renamed: 2 });
    expect(rows('qualifying_totals').map((r) => r.eventName)).toEqual(['2026 Virus Series', '2026 Virus Series', 'Nationals']);
    expect(scheduled.map((s) => s.name)).toEqual(['views:refresh']);
  });

  it('refuses to rename a missing event or onto an existing one', async () => {
    const { ctx, rows } = fakeMutationCtx({ qualifying_totals: [stored('Virus Series', '64'), stored('2026 Virus Series', '71')] });
    await expect(rename(ctx, { from: 'Missing', to: 'Anything' })).rejects.toThrow('no Missing');
    await expect(rename(ctx, { from: 'Virus Series', to: '2026 Virus Series' })).rejects.toThrow('existing event');
    await expect(rename(ctx, { from: 'Virus Series', to: ' ' })).rejects.toThrow('required');
    expect(rows('qualifying_totals').map((r) => r.eventName)).toEqual(['Virus Series', '2026 Virus Series']);
  });

  it("deletes one event's totals and refuses an unknown event", async () => {
    const { ctx, rows } = fakeMutationCtx({ qualifying_totals: [stored('Nationals', '64'), stored('Nationals', '71'), stored('Other', '71')] });
    expect(await remove(ctx, { eventName: 'Nationals' })).toEqual({ deleted: 2 });
    expect(rows('qualifying_totals')).toEqual([stored('Other', '71')]);
    await expect(remove(ctx, { eventName: 'Nationals' })).rejects.toThrow('no Nationals');
  });
});
