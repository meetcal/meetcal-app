import { settleWchResultFile, wchFileContext, wchResultFiles } from '../convex/ingest';
import {
  displayName,
  fileFormat,
  isDue,
  MATCH_SAMPLE,
  matchSample,
  matchWindow,
  meetIdentity,
  meetTitle,
  MAX_FILE_ATTEMPTS,
  RECHECK_DAYS,
  storedResults,
  type LedgerEntry,
} from '../convex/scrapers/parse/wchResults';
import type { OwlcmsResult } from '../convex/scrapers/parse/owlcms';
import { WCH_EDITIONS } from '../convex/scrapers/parse/wchEditions';
import { wchEventId } from '../convex/lib/wch';
import { fakeDb, handlerOf } from './fakeDb';

jest.mock('../convex/lib/history', () => ({ writeHistories: jest.fn() }));
jest.mock('../convex/lib/views', () => ({ bumpVersion: jest.fn() }));
jest.mock('../convex/views', () => ({ scheduleRefresh: jest.fn() }));

const NOW = Date.parse('2026-12-19T12:00:00Z');
const DAY_MS = 24 * 60 * 60 * 1000;

describe('displayName', () => {
  it.each([
    ['James SMITH II', 'James Smith II'],
    ['Daisy HART', 'Daisy Hart'],
    ['Ivy-Marie BUZINHANI-BRUSTELLO', 'Ivy-Marie Buzinhani-Brustello'],
    ["Sean O'NEIL", "Sean O'Neil"],
    ['Anna McDONALD', 'Anna McDONALD'],
    ['Eisley Chang', 'Eisley Chang'],
    ['J  ÉLOÏSE', 'J Éloïse'],
  ])('writes %s as %s', (name, shown) => {
    expect(displayName(name)).toBe(shown);
  });
});

describe('fileFormat', () => {
  const bytes = (text: string) => new TextEncoder().encode(text);

  it('tells a PDF from a workbook and refuses anything else', () => {
    expect(fileFormat(bytes('%PDF-1.7'))).toBe('pdf');
    expect(fileFormat(new Uint8Array([0x50, 0x4b, 3, 4, 20]))).toBe('xlsx');
    expect(fileFormat(bytes('<!DOCTYPE html>'))).toBeNull();
    expect(fileFormat(new Uint8Array())).toBeNull();
  });
});

describe('isDue', () => {
  const entry = (status: LedgerEntry['status'], date: string | null, attempts = 0, checkedAt = NOW - DAY_MS): LedgerEntry => ({ status, date, attempts, checkedAt });
  const daysAgo = (days: number) => new Date(NOW - days * DAY_MS).toISOString().slice(0, 10);

  it('reads a file never seen before', () => {
    expect(isDue(undefined, NOW)).toBe(true);
  });

  it(`re-reads a meet from the last ${RECHECK_DAYS} days and leaves older ones alone`, () => {
    expect(isDue(entry('stored', daysAgo(3)), NOW)).toBe(true);
    expect(isDue(entry('stored', daysAgo(RECHECK_DAYS + 1)), NOW)).toBe(false);
    expect(isDue(entry('empty', null), NOW)).toBe(false);
  });

  it(`retries a failed file up to ${MAX_FILE_ATTEMPTS} times`, () => {
    expect(isDue(entry('failed', null, MAX_FILE_ATTEMPTS - 1), NOW)).toBe(true);
    expect(isDue(entry('unreadable', null, MAX_FILE_ATTEMPTS), NOW)).toBe(false);
  });

  it('skips a file already checked in this pass', () => {
    expect(isDue(entry('failed', daysAgo(1), 1, NOW), NOW, NOW - 1000)).toBe(false);
  });
});

describe('meetTitle', () => {
  it.each([
    ['2026 Lucifer’s Heavenly Lifts – Men', '2026 Lucifer’s Heavenly Lifts'],
    ["2023 Canadian Masters Championships - Women's Results", '2023 Canadian Masters Championships'],
    ['2019 Canadian Masters Championships - Comprehensive Results', '2019 Canadian Masters Championships'],
    ['2026 Spring Open Results', '2026 Spring Open'],
    ['Men', 'Men'],
    ['2026 Nova Scotia Championships', '2026 Nova Scotia Championships'],
    ['Québec Open II (Ouvert à tous & toutes) - Résultats Jeunesse Femmes', 'Québec Open II (Ouvert à tous & toutes)'],
    ['FHQ CLASSIQUE PROVINCIALE & Championnat Maîtres du Québec - Résultats Senior H & F Sinclair', 'FHQ CLASSIQUE PROVINCIALE & Championnat Maîtres du Québec'],
    ['Championnat Canadien Junior - Résultats Championnat Canadien Junior Hommes 6 essais', 'Championnat Canadien Junior'],
    ['Senior Nationals 2025 - Results Book', 'Senior Nationals 2025'],
    ['2024 Method Summer Classic Final Results Package', '2024 Method Summer Classic'],
    ['Masters Provincials 2026 Results Package', 'Masters Provincials 2026'],
    ['2024 Method Summer Classic Final Results Package.xls', '2024 Method Summer Classic'],
    ['2025 Junior-Female-ResultsPackage', '2025 Junior'],
    ['2025 Junior-Male-ResultsPackage', '2025 Junior'],
    ['Results_Book__Junior Nationals 2026', 'Junior Nationals 2026'],
    ['2025 Ogopogo Results Updated', '2025 Ogopogo'],
    ['2025 Valhalla Open Results Package (1)', '2025 Valhalla Open'],
    ['Semifinal Results', 'Semifinal'],
    ['2025 Northern Open - Draft', '2025 Northern Open'],
    ['2024 Cup (COMBINED) Results', '2024 Cup'],
    ['Québec open 1 (2025)', 'Québec open 1 (2025)'],
    ['2022-Canadian-Invitational-Final', '2022 Canadian Invitational Final'],
    ['valhalla-2022', 'valhalla 2022'],
    ['valhalla-2022-results (3)', 'valhalla 2022'],
    ['2025 Method Winter 2025_Open_2025-12-13_21h39_29', '2025 Method Winter 2025 Open'],
    ['Final Results', 'Final Results'],
  ])('reads %s as %s', (title, meet) => {
    expect(meetTitle(title)).toBe(meet);
  });
});

describe('meetIdentity', () => {
  it('names one event for every file of a meet its listing dates, whatever half the file holds', () => {
    const men = meetIdentity({ title: '2026 Lucifer’s Heavenly Lifts – Men', date: '2026-09-26' }, { title: "Lucifer's Heavenly Lifts", date: null }, null);
    const women = meetIdentity({ title: '2026 Lucifer’s Heavenly Lifts – Women', date: '2026-09-26' }, { title: null, date: null }, null);
    expect(men).toEqual(women);
    expect(men).toMatchObject({ title: '2026 Lucifer’s Heavenly Lifts', date: '2026-09-26' });
    expect(men?.eventId).toMatch(/^wch-20260926-[0-9a-f]{8}$/);
  });

  it('prefers the date the file prints to its listing', () => {
    expect(meetIdentity({ title: 'Senior Canadian Championships', date: '2025-05-18' }, { title: null, date: '2025-05-19' }, null)?.date).toBe('2025-05-19');
  });

  it('leaves an undated file unresolved even when the name supplies a year', () => {
    expect(meetIdentity({ title: '2024 Canadian Masters Championships', date: null }, { title: null, date: null })).toBeNull();
    expect(meetIdentity({ title: 'Mistletoe Challenge', date: null }, { title: null, date: null })).toBeNull();
  });

  it('requires a unique match for a results link reused by multiple events', () => {
    const listing = { title: 'Spring', date: '2025-04-01', alternatives: [{ title: 'Fall', date: '2026-10-16' }] };
    expect(meetIdentity(listing, { title: null, date: '2026-10-16' })?.title).toBe('Fall');
    expect(meetIdentity(listing, { title: null, date: null })).toBeNull();
    expect(meetIdentity(listing, { title: null, date: '2025-04-31' })).toBeNull();
  });
});

describe('matchWindow', () => {
  it('looks two weeks around a known date, and over the whole year otherwise', () => {
    expect(matchWindow({ date: '2026-01-05' }, 'x')).toEqual({ from: '2025-12-22', to: '2026-01-19' });
    expect(matchWindow(null, '2025 JR Nationals- Saskatoon')).toEqual({ from: '2025-01-01', to: '2025-12-31' });
    expect(matchWindow(null, 'Chalk N Awe')).toBeNull();
  });
});

describe('matchSample', () => {
  it('takes lifters who totalled, in a fixed order, at most a sample of them', () => {
    const rows = Array.from({ length: MATCH_SAMPLE + 5 }, (_, i) => ({ name: `Lifter ${String(i).padStart(2, '0')}`, age: "Open Men's 89kg", total: i }));
    const sample = matchSample([...rows].reverse());
    expect(sample).toHaveLength(MATCH_SAMPLE);
    expect(sample[0]).toEqual({ nameKey: 'lifter 01', age: "Open Men's 89kg", total: 1 });
  });
});

const lifter = (name: string, category: string, extra: Partial<OwlcmsResult> = {}): OwlcmsResult => ({
  name,
  category,
  bodyWeight: 57.1,
  team: 'EBW',
  born: 2009,
  snatch1: 35,
  snatch2: -38,
  snatch3: 38,
  snatchBest: 38,
  cj1: 48,
  cj2: null,
  cj3: null,
  cjBest: 48,
  total: 86,
  ...extra,
});

describe('storedResults', () => {
  const meet = { eventId: 'wch-20260412-00000000', meet: '2026 Spring Open', date: '2026-04-12' };

  it('stores each lifter as a WCH result with an age the leaderboard reads', () => {
    expect(storedResults([lifter('Chloe HINZ', 'JR F 58')], meet)).toEqual([
      {
        ...meet,
        name: 'Chloe Hinz',
        age: "Junior Women's 58kg",
        bodyWeight: 57.1,
        snatch1: 35,
        snatch2: -38,
        snatch3: 38,
        snatchBest: 38,
        cj1: 48,
        cj2: undefined,
        cj3: undefined,
        cjBest: 48,
        total: 86,
        adaptive: false,
        federation: 'WCH',
      },
    ]);
  });

  it('keeps one row per lifter and age, whatever the case of the name', () => {
    const rows = storedResults([lifter('Chloe HINZ', 'JR F 58'), lifter('Chloe Hinz', 'JR F 58', { total: 87 }), lifter('Chloe Hinz', 'SR F 58', { total: 88 })], meet);
    expect(rows.map((row) => [row.age, row.total])).toEqual([
      ["Junior Women's 58kg", 86],
      ["Senior Women's 58kg", 88],
    ]);
  });

  it('stores a lift ranked in several age groups once, under the narrowest', () => {
    const rows = storedResults(
      [lifter('Brea ISENOR', 'SR F 58'), lifter('Brea ISENOR', 'JR F 58'), lifter('Dana ROY', 'OPEN F 58'), lifter('Dana ROY', 'W35 58'), lifter('Dana ROY', 'SR F 58')],
      meet,
    );
    expect(rows.map((row) => [row.name, row.age])).toEqual([
      ['Brea Isenor', "Junior Women's 58kg"],
      ['Dana Roy', "Masters (35-39) Women's 58kg"],
    ]);
  });
});

const settle = handlerOf<
  { file: Record<string, unknown>; allowShrink?: boolean; preserve?: boolean; verifiedScan?: boolean; rows?: Record<string, unknown>[] },
  { deleted: number; status: string }
>(settleWchResultFile);
const lookup = handlerOf<{ urls: string[] }, { url: string; status: string; attempts: number }[]>(wchResultFiles);
type Known = { eventId: string; meet: string; date: string } | null;
type ContextArgs = {
  preserve?: boolean;
  url: string;
  source: string;
  contentHash: string;
  identity: Known;
  results: { name: string; age: string }[];
  sample: { nameKey: string; age: string; total: number }[];
  window: { from: string; to: string } | null;
};
const context = handlerOf<ContextArgs, { mirrorOf: string | null; event: Known; refusal: string | null }>(wchFileContext);
const ask = (args: Partial<ContextArgs>): ContextArgs => ({ url: URL_B, source: 'bc', contentHash: 'other', identity: null, results: [], sample: [], window: null, ...args });

const EVENT = 'wch-20260412-00000001';
const URL_A = 'https://bcweightlifting.ca/spring-women.pdf';
const URL_B = 'https://bcweightlifting.ca/spring-men.pdf';

const storedFile = (url: string, names: readonly string[], extra: Record<string, unknown> = {}) => ({
  url,
  source: 'bc',
  status: 'stored',
  eventId: EVENT,
  meet: '2026 Spring Open',
  date: '2026-04-12',
  contentHash: `hash-${url}`,
  results: names.map((name) => ({ name, age: "Open Women's 58kg" })),
  ...extra,
});

const resultRow = (name: string) => ({
  eventId: EVENT,
  meet: '2026 Spring Open',
  date: '2026-04-12',
  name,
  nameKey: name.toLowerCase(),
  age: "Open Women's 58kg",
  total: 100,
  adaptive: false,
  federation: 'WCH',
});

const names = (count: number, prefix = 'Lifter') => Array.from({ length: count }, (_, i) => `${prefix} ${i}`);

describe('Canadian result repairs', () => {
  const ann = { ...resultRow('Ann Lee'), bodyWeight: 57.5, snatch1: 38, snatchBest: 40, cj1: -57, cjBest: 60 };
  const input = { ...resultRow('Ann Lee'), snatchBest: 40, cjBest: 60 };
  const file = storedFile(URL_A, ['Ann Lee']);

  it('retains absent lifters and earlier attempts on a partial re-read, including a repeat of the repair', async () => {
    const other = { ...ann, federation: 'BWL', total: 105 };
    const { db, rows } = fakeDb({ lifting_results: [ann, other, resultRow('Bea Cho')] });
    await settle({ db }, { file: storedFile(URL_A, ['Ann Lee', 'Bea Cho']) });
    for (let iteration = 0; iteration < 2; iteration++) {
      await expect(settle({ db }, { file, rows: [{ ...input, cj2: 60 }], preserve: true })).resolves.toEqual({ deleted: 0, status: 'stored' });
      expect(rows('lifting_results')).toHaveLength(3);
      expect(rows('lifting_results')).toContainEqual(expect.objectContaining({ ...ann, cj2: 60 }));
      expect(rows('lifting_results')).toContainEqual(expect.objectContaining(other));
      expect(rows('wch_result_files')[0]?.results).toHaveLength(2);
    }
  });

  it.each([true, false])('reconciles a full and short result in either order and keeps both file keys current (short first %s)', async (shortFirst) => {
    const { db, rows } = fakeDb({});
    const age = "Open Women's";
    const summary = { file: storedFile(URL_B, ['Ann Lee'], { results: [{ name: ann.name, age }] }), rows: [{ ...input, age, bodyWeight: ann.bodyWeight }] };
    const detail = { file, rows: [ann] };
    const ordered = shortFirst ? [summary, detail] : [detail, summary];
    for (const batch of [...ordered, ...ordered]) await settle({ db }, { ...batch, preserve: true });
    expect(rows('lifting_results')).toEqual([expect.objectContaining(ann)]);
    expect(rows('wch_result_files').map((f) => f.results)).toEqual([file.results, file.results]);
  });

  it.each([{ bodyWeight: 56 }, { snatchBest: 39, cjBest: 61 }, { bodyWeight: undefined }])(
    'requires a match on body weight and both lifts before joining a summary (%j)',
    async (difference) => {
      const { db, rows } = fakeDb({});
      const age = "Open Women's";
      await settle({ db }, { file, rows: [ann], preserve: true });
      await settle(
        { db },
        { file: storedFile(URL_B, [], { results: [{ name: ann.name, age }] }), rows: [{ ...input, bodyWeight: ann.bodyWeight, age, ...difference }], preserve: true },
      );
      expect(rows('lifting_results')).toHaveLength(2);
    },
  );

  it('leaves an ambiguous partial match separate from both other performances', async () => {
    const { db, rows } = fakeDb({});
    const junior = { ...ann, age: "Junior Women's 58kg" };
    const age = "Open Women's";
    await settle({ db }, { file: { ...file, results: [...file.results, { name: ann.name, age: junior.age }] }, rows: [ann, junior], preserve: true });
    await settle({ db }, { file: storedFile(URL_B, [], { results: [{ name: ann.name, age }] }), rows: [{ ...ann, age }], preserve: true });
    expect(rows('lifting_results')).toHaveLength(3);
  });

  it('repairs a guest annotation and a Québec Masters age band in place only for the unchanged source', async () => {
    const annotated = { ...ann, name: 'Ann ( Inv ) Lee', nameKey: 'ann ( inv ) lee', age: "Open Women's 35kg" };
    const corrected = { ...ann, age: "Masters (35-39) Women's" };
    const first = { name: annotated.name, age: annotated.age };
    const last = { name: corrected.name, age: corrected.age };
    for (const sameFile of [true, false]) {
      const { db, rows, docs } = fakeDb({ lifting_results: [annotated] });
      const id = docs('lifting_results')[0]?._id;
      await settle({ db }, { file: { ...file, results: [first] } });
      const revised = { ...file, results: [last], contentHash: sameFile ? file.contentHash : 'another-document' };
      await settle({ db }, { file: revised, rows: [corrected], preserve: true });
      if (sameFile) {
        expect(docs('lifting_results')).toEqual([expect.objectContaining({ ...corrected, _id: id })]);
        expect(rows('wch_result_files')[0]?.results).toEqual([last]);
      } else {
        expect(rows('lifting_results')).toHaveLength(2);
        expect(rows('lifting_results')[0]).toMatchObject(annotated);
      }
    }
  });

  it('refuses invalid totals, mismatched dates, and a non-Canadian event ID before writing the batch', async () => {
    const { db, rows } = fakeDb({});
    await expect(settle({ db }, { file: { ...file, results: [...file.results, ...file.results] }, rows: [ann, ann], preserve: true })).rejects.toThrow('duplicate Canadian');
    for (const overrides of [{ snatch1: 45 }, { total: NaN }, { snatchBest: -1, total: 0 }, { bodyWeight: -4 }]) {
      await expect(settle({ db }, { file, rows: [{ ...ann, ...overrides }], preserve: true })).rejects.toThrow('inconsistent');
    }
    await expect(settle({ db }, { file, rows: [{ ...ann, total: 101 }], preserve: true })).rejects.toThrow('inconsistent');
    await expect(settle({ db }, { file, rows: [{ ...ann, date: '2026-04-13' }], preserve: true })).rejects.toThrow('does not belong');
    await expect(settle({ db }, { file: { ...file, eventId: 'us-1' }, rows: [{ ...ann, eventId: 'us-1' }], preserve: true })).rejects.toThrow('invalid Canadian');
    expect(rows('lifting_results')).toHaveLength(0);
    expect(rows('wch_result_files')).toHaveLength(0);
  });

  it('accepts a verified transcription once and only for an unchanged empty ledger entry', async () => {
    const { db, rows } = fakeDb({});
    const edition = WCH_EDITIONS.find((e) => e.title === '2021 Canadian Masters Championships');
    if (!edition) throw new Error('missing 2021 Masters results');
    const { date, title: meet } = edition;
    const contentHash = edition.hashes[0];
    const event = { date, meet, eventId: wchEventId(meet, date) };
    const scan = { ...file, ...event, contentHash };
    const batch = { file: scan, rows: [{ ...ann, ...event }], preserve: true, verifiedScan: true };
    const empty = { ...file, contentHash, eventId: null, meet: null, results: [], status: 'empty' };
    await expect(settle({ db }, batch)).rejects.toThrow('expected an unparsed');
    await settle({ db }, { file: empty });
    await expect(settle({ db }, { ...batch, file: { ...scan, contentHash: 'changed' } })).rejects.toThrow('verified Canadian edition');
    await expect(settle({ db }, { ...batch, file: { ...scan, source: 'other' } })).rejects.toThrow('same source and hash');
    await expect(settle({ db }, { ...batch, preserve: false })).rejects.toThrow('guarded');
    await expect(settle({ db }, batch)).resolves.toEqual({ deleted: 0, status: 'stored' });
    await expect(settle({ db }, batch)).rejects.toThrow('expected an unparsed');
    await settle({ db }, { file: empty });
    expect(rows('lifting_results')).toEqual([expect.objectContaining({ ...ann, ...event })]);
    expect(rows('wch_result_files')[0]).toMatchObject(scan);
  });

  it('cannot move another federation or turn a partial backup into an empty file', async () => {
    const { db, rows } = fakeDb({ lifting_results: [ann] });
    await settle({ db }, { file });
    for (const status of ['empty', 'mirror', 'unreadable']) {
      await settle({ db }, { file: { ...file, eventId: null, meet: null, results: [], status }, preserve: true });
      expect(rows('wch_result_files')[0]).toMatchObject({ eventId: EVENT, results: file.results });
      expect(rows('lifting_results')).toHaveLength(1);
    }
    await expect(settle({ db }, { file, rows: [{ ...input, federation: 'USAW' }], preserve: true })).rejects.toThrow('does not belong');
    await expect(settle({ db }, { file, rows: [input], preserve: true, allowShrink: true })).rejects.toThrow('cannot prune');
    const moved = 'wch-20261201-00000001';
    await expect(settle({ db }, { file: { ...file, eventId: moved }, rows: [{ ...input, eventId: moved }], preserve: true })).rejects.toThrow('cannot move');
  });

  it('corrects only the Canadian file and its siblings when the exact same document gains an official date', async () => {
    const old = { eventId: 'wch-20260000-00000001', meet: 'Spring Open DRAFT', date: '2026-11-30' };
    const { db, rows } = fakeDb({
      lifting_results: [
        { ...ann, ...old },
        { ...resultRow('Bea Cho'), ...old },
        { ...ann, ...old, federation: 'USAW' },
      ],
    });
    await settle({ db }, { file: storedFile(URL_A, ['Ann Lee'], old) });
    await settle({ db }, { file: storedFile(URL_B, ['Bea Cho'], old) });
    const identity = { eventId: EVENT, meet: file.meet, date: file.date };
    const answer = await context({ db }, ask({ url: URL_A, contentHash: file.contentHash, identity, results: file.results, preserve: true }));
    const corrected = { ...identity, eventId: old.eventId };
    expect(answer.event).toEqual(corrected);
    await settle({ db }, { file: { ...file, ...corrected }, rows: [{ ...input, ...corrected }], preserve: true });
    expect(rows('wch_result_files')).toEqual([expect.objectContaining(corrected), expect.objectContaining(corrected)]);
    expect(rows('lifting_results')).toEqual([expect.objectContaining(corrected), expect.objectContaining(corrected), expect.objectContaining({ ...old, federation: 'USAW' })]);
  });

  it('refuses an unexpected change in a damaged file, and repairs a previously misread rank', async () => {
    const { db, rows } = fakeDb({ lifting_results: [ann] });
    await settle({ db }, { file });
    await expect(settle({ db }, { file, rows: [{ ...input, cjBest: 58, total: 98 }], preserve: true })).rejects.toThrow('conflicting partial');
    const previous = { ...ann, snatchBest: 40, cjBest: 1, total: 100 };
    const damaged = fakeDb({ lifting_results: [previous] });
    await settle({ db: damaged.db }, { file, rows: [input], preserve: true });
    expect(damaged.rows('lifting_results')[0]).toMatchObject({ ...input, snatch1: 38 });
    expect(damaged.rows('lifting_results')[0]).not.toHaveProperty('cj1');
    expect(rows('lifting_results')[0]).toMatchObject(ann);
  });
});

describe('settleWchResultFile', () => {
  it('deletes the results a re-read file no longer holds', async () => {
    const all = names(20);
    const { db, rows } = fakeDb({ lifting_results: all.map(resultRow) });
    await settle({ db }, { file: storedFile(URL_A, all) });
    expect(await settle({ db }, { file: storedFile(URL_A, all.slice(1)) })).toEqual({ deleted: 1, status: 'stored' });
    expect(rows('lifting_results').map((row) => row.name)).not.toContain('Lifter 0');
    expect(rows('wch_result_files')).toHaveLength(1);
  });

  it('keeps a result another file of the same meet still holds', async () => {
    const { db, rows } = fakeDb({ lifting_results: ['Ann Lee', 'Bea Cho'].map(resultRow) });
    await settle({ db }, { file: storedFile(URL_A, ['Ann Lee', 'Bea Cho']) });
    await settle({ db }, { file: storedFile(URL_B, ['Bea Cho']) });
    await settle({ db }, { file: storedFile(URL_A, ['Ann Lee']) });
    expect(rows('lifting_results').map((row) => row.name).sort()).toEqual(['Ann Lee', 'Bea Cho']);
  });

  it('refuses to delete most of a file at once, and does it with allowShrink', async () => {
    const all = names(20);
    const { db, rows } = fakeDb({ lifting_results: all.map(resultRow) });
    await settle({ db }, { file: storedFile(URL_A, all) });
    await expect(settle({ db }, { file: storedFile(URL_A, all.slice(0, 5)) })).rejects.toThrow('refusing to delete 15 of the 20 results');
    expect(rows('lifting_results')).toHaveLength(20);
    expect(await settle({ db }, { file: storedFile(URL_A, all.slice(0, 5)), allowShrink: true })).toEqual({ deleted: 15, status: 'stored' });
  });

  it('keeps what a file stored when a later read fails, and gives up after repeated failures', async () => {
    const { db, rows } = fakeDb({ lifting_results: ['Ann Lee'].map(resultRow) });
    await settle({ db }, { file: storedFile(URL_A, ['Ann Lee']) });
    const failed = { ...storedFile(URL_A, []), status: 'failed', eventId: null, meet: null, contentHash: null, error: 'HTTP 503' };
    const statuses = [];
    for (let attempt = 0; attempt < MAX_FILE_ATTEMPTS; attempt++) statuses.push((await settle({ db }, { file: failed })).status);
    expect(statuses).toEqual([...Array.from({ length: MAX_FILE_ATTEMPTS - 1 }, () => 'failed'), 'unreadable']);
    expect(rows('lifting_results')).toHaveLength(1);
    expect(rows('wch_result_files')[0]).toMatchObject({ results: [{ name: 'Ann Lee' }], error: 'HTTP 503', attempts: MAX_FILE_ATTEMPTS });
    expect(await lookup({ db }, { urls: [URL_A, URL_B] })).toEqual([expect.objectContaining({ url: URL_A, status: 'unreadable', attempts: MAX_FILE_ATTEMPTS })]);
  });

  it('never deletes a result of another federation under the same event', async () => {
    const { db, rows } = fakeDb({ lifting_results: [resultRow('Ann Lee'), { ...resultRow('Bea Cho'), federation: 'USAW' }] });
    await settle({ db }, { file: storedFile(URL_A, ['Ann Lee', 'Bea Cho']) });
    await settle({ db }, { file: storedFile(URL_A, []), allowShrink: true });
    expect(rows('lifting_results').map((row) => row.name)).toEqual(['Bea Cho']);
  });
});

describe('wchFileContext', () => {
  it('names the stored file with the same bytes, and the meet the event already uses', async () => {
    const { db } = fakeDb();
    await settle({ db }, { file: storedFile(URL_A, ['Ann Lee'], { meet: 'Spring Open (BC)' }) });
    const known = { eventId: EVENT, meet: 'Spring Open (BC)', date: '2026-04-12' };
    const identity = { eventId: EVENT, meet: 'Spring Open', date: '2026-04-12' };
    expect(await context({ db }, ask({ contentHash: `hash-${URL_A}`, identity }))).toEqual({ mirrorOf: URL_A, event: null, refusal: null });
    expect(await context({ db }, ask({ url: URL_A, contentHash: `hash-${URL_A}`, identity, results: [{ name: 'Ann Lee', age: "Open Women's 58kg" }] }))).toEqual({
      mirrorOf: null,
      event: known,
      refusal: null,
    });
    const fresh = { eventId: 'wch-20260101-00000000', meet: 'New Year Open', date: '2026-01-01' };
    expect(await context({ db }, ask({ identity: fresh }))).toEqual({ mirrorOf: null, event: fresh, refusal: null });
    expect(await context({ db }, ask({}))).toEqual({ mirrorOf: null, event: null, refusal: null });
  });

  it('checks a re-read against the event it will be stored under, even when no lifter matches and its own last read failed', async () => {
    const all = names(20);
    const { db } = fakeDb({ lifting_results: all.map(resultRow) });
    await settle({ db }, { file: storedFile(URL_A, all) });
    await settle({ db }, { file: { ...storedFile(URL_A, []), status: 'failed', eventId: null, meet: null, contentHash: null, error: 'HTTP 503' } });
    const results = all.map((name) => ({ name, age: "Open Women's 58kg" }));
    const changedTotals = all.map((name) => ({ nameKey: name.toLowerCase(), age: "Open Women's 58kg", total: 999 })).slice(0, MATCH_SAMPLE);
    const identity = { eventId: EVENT, meet: '2026 Spring Open', date: '2026-04-12' };
    const answer = await context({ db }, ask({ url: URL_A, identity, results, sample: changedTotals, window: { from: '2026-03-29', to: '2026-04-26' } }));
    expect(answer).toEqual({ mirrorOf: null, event: identity, refusal: null });
  });

  const stored = (name: string, total: number, extra: Record<string, unknown> = {}) => ({ ...resultRow(name), total, ...extra });
  const sampleOf = (rows: readonly { name: string; total: number }[]) => rows.map(({ name, total }) => ({ nameKey: name.toLowerCase(), age: "Open Women's 58kg", total }));
  const lifters = ['Ann Lee', 'Bea Cho', 'Cy Doe', 'Di Fox', 'Ed Gil'].map((name, i) => ({ name, total: 100 + i }));
  const yearWindow = { from: '2026-01-01', to: '2026-12-31' };

  it('finds the stored meet that holds enough of the file’s lifters with the same category and total', async () => {
    const { db } = fakeDb({ lifting_results: lifters.map(({ name, total }) => stored(name, total)) });
    const answer = await context({ db }, ask({ sample: sampleOf(lifters), window: yearWindow, identity: { eventId: 'wch-20260000-ffffffff', meet: 'Spring Open', date: '2026-06-30' } }));
    expect(answer.event).toEqual({ eventId: EVENT, meet: '2026 Spring Open', date: '2026-04-12' });
  });

  it('matches no meet on too few lifters, on other totals, on other federations, or outside the window', async () => {
    const { db } = fakeDb({
      lifting_results: [
        ...lifters.slice(0, 2).map(({ name, total }) => stored(name, total)),
        ...lifters.slice(2).map(({ name, total }) => stored(name, total + 1)),
        ...lifters.map(({ name, total }) => stored(name, total, { federation: 'USAW', eventId: '7001' })),
      ],
    });
    expect((await context({ db }, ask({ sample: sampleOf(lifters), window: yearWindow }))).event).toBeNull();
    const all = fakeDb({ lifting_results: lifters.map(({ name, total }) => stored(name, total)) });
    expect((await context({ db: all.db }, ask({ sample: sampleOf(lifters), window: { from: '2025-01-01', to: '2025-12-31' } }))).event).toBeNull();
  });

  it('refuses a sample larger than a match reads', async () => {
    const { db } = fakeDb();
    const sample = Array.from({ length: MATCH_SAMPLE + 1 }, (_, i) => ({ nameKey: `n${i}`, age: 'a', total: 1 }));
    await expect(context({ db }, ask({ sample, window: yearWindow }))).rejects.toThrow(`at most ${MATCH_SAMPLE} lifters`);
  });
});
