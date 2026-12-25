import { ALBERTA_2005, WCH_EDITIONS, verifiedEdition } from '../convex/lib/wchEditions';
import { MATCH_SAMPLE, MAX_FILE_ATTEMPTS } from '../convex/lib/wchMatch';
import { fileFormat } from '../convex/scrapers/lib/fileFormat';
import { removeWchResultCopies, settleWchResultFile, wchFileContext, wchResultFiles } from '../convex/ingest';
import { WCH_FILES_OF_ONE_KEY_MAX } from '../convex/ingest/wchFiles';
import {
  displayName,
  isDue,
  matchSample,
  matchWindow,
  meetIdentity,
  meetTitle,
  RECHECK_DAYS,
  storedResults,
  type LedgerEntry,
} from '../convex/scrapers/parse/wchResults';
import type { OwlcmsResult } from '../convex/scrapers/parse/owlcms';
import { wchEventId } from '../convex/lib/wch';
import { fakeDb, handlerOf } from './support/fakeDb';

jest.mock('../convex/lib/history', () => ({ writeHistories: jest.fn() }));
jest.mock('../convex/lib/views', () => ({ bumpVersion: jest.fn() }));
jest.mock('../convex/views/shared', () => ({ scheduleRefresh: jest.fn() }));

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
        wchBirthYear: 2009,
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
  { file: Record<string, unknown>; allowShrink?: boolean; preserve?: boolean; verifiedScan?: boolean; rows?: Record<string, unknown>[]; snatchRanks?: (number | null | { age: string; rank: number }[])[] },
  { deleted: number; status: string }
>(settleWchResultFile);
const lookup = handlerOf<{ urls: string[] }, { url: string; status: string; attempts: number }[]>(wchResultFiles);
const removeCopies = handlerOf<{ files: Record<string, unknown>[]; dryRun: boolean }, { verified: number; deleted: number }>(removeWchResultCopies);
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

  const complete = { ...ann, snatch2: -40, snatch3: 40, cj2: 60, cj3: -63 };

  it('enriches a zero-total entry in the same book without a new performance or a different ID', async () => {
    const confirmed = { ...ann, wchBirthYear: 2007, snatch1: -38, snatchBest: 0, cjBest: 0, total: 0 };
    const prior = { ...confirmed, age: '58kg' };
    const book = { ...file, results: [{ name: ann.name, age: prior.age }] };
    const { db, rows, docs } = fakeDb({ lifting_results: [prior], wch_result_files: [book] });
    const id = docs('lifting_results')[0]?._id;
    const replay = { file, rows: [confirmed], preserve: true };
    await settle({ db }, replay);
    await settle({ db }, replay);
    expect(rows('lifting_results')).toEqual([confirmed]);
    expect(docs('lifting_results')[0]?._id).toBe(id);
    expect(rows('wch_result_files')[0]?.results).toEqual(file.results);
  });

  it.each([{ wchBirthYear: 2006 }, { age: '59kg' }, { snatch1: -37 }])('leaves zero totals with conflicting evidence separate (%j)', async (conflict) => {
    const confirmed = { ...ann, wchBirthYear: 2007, snatch1: -38, snatchBest: 0, cjBest: 0, total: 0 };
    const prior = { ...confirmed, age: '58kg', ...conflict };
    const book = { ...file, results: [{ name: ann.name, age: prior.age }] };
    const { db, rows } = fakeDb({ lifting_results: [prior], wch_result_files: [book] });
    await settle({ db }, { file, rows: [confirmed], preserve: true });
    expect(rows('lifting_results')).toEqual([prior, confirmed]);
  });

  const westerns = '94a25044c518f9112a133dc8b9f4dc981e026e84099e22f09d4613566e35a829#page=20';
  const juniors = 'ad57759a9584f72b7e2adba737008d1014539c7411c21d0c0ac436d3014e70ae';
  const june = 'baa10699bdd339f9c9e0387f9c1bc29c522cdc42d21f42050ef1db580c39dc49';

  it.each([
    [westerns, '2018 Westerns', '2018-03-24', 3],
    [juniors, '2019 JR Nationals', '2019-01-19', 2],
    [june, '2023 Canadian Junior Championships', '2023-06-03', 5],
    ['af99e00754bc6616e651093c703f041de3148b5be55b5c2f9c8849fd497711af', '2019 Westerns', '2019-03-30', 2],
    ['94a25044c518f9112a133dc8b9f4dc981e026e84099e22f09d4613566e35a829', '2018 Juniors', '2018-01-20', 3],
  ] as const)('joins every verified source of %s before the old title or date is replayed', async (book, meet, date, count) => {
    const edition = verifiedEdition(book);
    if (!edition) throw new Error('missing edition');
    const old = { eventId: wchEventId(meet, date), meet, date };
    const identity = { eventId: wchEventId(edition.title, edition.date), meet: edition.title, date: edition.date };
    const retained = { ...identity, eventId: old.eventId };
    expect(edition.hashes).toHaveLength(count);
    for (const contentHash of edition.hashes) {
      const other = edition.hashes.find((hash) => hash !== contentHash);
      if (!other) throw new Error('missing companion file');
      expect(verifiedEdition(contentHash)).toBe(edition);
      expect(meetIdentity({ title: meet, date }, { title: meet, date }, contentHash)).toMatchObject({ title: edition.title, date: edition.date });
      const prior = { ...file, ...old, contentHash: other };
      const { db, rows } = fakeDb({ lifting_results: [{ ...complete, ...old }], wch_result_files: [prior] });
      const event = await context({ db }, ask({ contentHash, identity }));
      expect(event).toEqual({ mirrorOf: null, event: retained, refusal: null });
      const batch = { file: { ...file, url: URL_B, contentHash }, preserve: true };
      await expect(settle({ db }, { ...batch, file: { ...batch.file, ...identity }, rows: [{ ...input, ...identity }] })).rejects.toThrow('wrong event');
      await settle({ db }, { ...batch, file: { ...batch.file, ...retained }, rows: [{ ...input, ...retained }] });
      expect(rows('lifting_results')).toEqual([{ ...complete, ...retained }]);
      expect(rows('wch_result_files')).toMatchObject([retained, retained]);
      expect((await context({ db }, ask({ url: URL_A, contentHash: other, identity }))).event).toEqual(retained);
    }
  });

  it.each(['stored', 'failed', 'unreadable'])('finds the original results of a single verified sheet when the old URL is %s', async (status) => {
    const { title: meet, date, hashes } = ALBERTA_2005;
    expect(hashes).toHaveLength(1);
    const contentHash = hashes[0] ?? '';
    const old = { meet: 'Alberta Provincials', date: '2005-01-01', eventId: wchEventId('Alberta Provincials', '2005-01-01') };
    const identity = { meet, date, eventId: wchEventId(meet, date) };
    const event = { ...identity, eventId: old.eventId };
    const prior = { ...file, ...old, status, contentHash };
    const { db, docs, rows } = fakeDb({ lifting_results: [{ ...complete, ...old }], wch_result_files: [prior] });
    const initial = docs('lifting_results');
    expect(await context({ db }, ask({ contentHash, identity }))).toEqual({ event, mirrorOf: null, refusal: null });
    const replacement = { ...file, url: URL_B, contentHash };
    await expect(settle({ db }, { file: { ...replacement, ...identity }, rows: [{ ...input, ...identity }] })).rejects.toThrow('wrong event');
    await settle({ db }, { file: { ...replacement, ...event }, rows: [{ ...input, ...event }] });
    expect(docs('lifting_results')).toEqual([{ ...initial[0], ...event }]);
    expect(rows('wch_result_files')).toMatchObject([{ ...event, status }, { ...event, status: 'stored' }]);
    expect(await context({ db }, ask({ url: 'third', contentHash, identity }))).toEqual({ event: null, mirrorOf: expect.any(String), refusal: null });
  });

  it('retains a unique result when a retitled file becomes a mirror, including on the next read', async () => {
    const edition = verifiedEdition(juniors);
    if (!edition) throw new Error('missing Junior championships');
    const { title: meet, date } = edition;
    const old = { meet: '2019 JR Nationals', date, eventId: wchEventId('2019 JR Nationals', date) };
    const identity = { meet, date, eventId: wchEventId(meet, date) };
    const event = { ...identity, eventId: old.eventId };
    const full = storedFile(URL_A, [ann.name, 'Bea Cho'], { ...old, contentHash: edition.hashes[1] });
    const shorter = { ...file, url: URL_B, ...old, contentHash: juniors };
    const original = [complete, { ...complete, ...resultRow('Bea Cho') }].map((row) => ({ ...row, ...old }));
    const { db, docs, rows } = fakeDb({ lifting_results: original, wch_result_files: [full, shorter] });
    const initial = docs('lifting_results');
    const askFor = (url: string) => context({ db }, ask({ url, contentHash: juniors, identity, results: shorter.results }));
    for (const url of [URL_A, URL_A, URL_B]) {
      expect(await askFor(url)).toEqual({ event, mirrorOf: null, refusal: null });
      expect(await settle({ db }, { file: { ...shorter, ...event, url }, rows: [{ ...input, ...event }] })).toEqual({ deleted: 0, status: 'stored' });
      expect(docs('lifting_results')).toEqual(initial.map((row) => ({ ...row, ...event })));
      expect(rows('wch_result_files')).toMatchObject([{ ...event, results: full.results }, { ...event, results: shorter.results }]);
    }
    expect(await askFor('third')).toEqual({ event: null, mirrorOf: expect.any(String), refusal: null });
  });

  it('cannot drop unique rows if a stale mirror decision reaches the write', async () => {
    const { db, rows } = fakeDb({ lifting_results: [complete], wch_result_files: [file] });
    const mirror = { ...file, status: 'mirror', contentHash: 'replacement', eventId: null, meet: null, date: null, results: [] };
    expect(await settle({ db }, { file: mirror })).toEqual({ deleted: 0, status: 'stored' });
    expect(rows('lifting_results')).toEqual([complete]);
    expect(rows('wch_result_files')).toMatchObject([file]);
  });

  it('finds a relocated revision only under the exact published title and date, without inferring corrections from new bytes', async () => {
    const edition = verifiedEdition(juniors);
    if (!edition) throw new Error('missing Junior championships');
    const { title: meet, date } = edition;
    const identity = { meet, date, eventId: wchEventId(meet, date) };
    const event = { ...identity, eventId: wchEventId('2019 JR Nationals', date) };
    const original = { ...file, ...event, contentHash: juniors };
    const { db, rows } = fakeDb({ lifting_results: [{ ...complete, ...event }], wch_result_files: [original] });
    const next = { ...file, url: URL_B, contentHash: 'unregistered' };
    const question = ask({ identity, contentHash: next.contentHash, results: next.results });
    expect(await context({ db }, question)).toEqual({ event, mirrorOf: null, refusal: null });
    for (const changed of [{ meet: 'Another meet', date }, { meet, date: '2019-01-21' }]) {
      const other = { ...changed, eventId: wchEventId(changed.meet, changed.date) };
      expect((await context({ db }, { ...question, identity: other })).event).toEqual(other);
    }
    await expect(settle({ db }, { file: { ...next, ...identity }, rows: [{ ...input, ...identity }] })).rejects.toThrow('wrong event');
    await expect(settle({ db }, { file: { ...next, ...event }, rows: [{ ...input, ...event, cjBest: 61, total: 101 }] })).rejects.toThrow('conflicting');
    expect(rows('lifting_results')).toEqual([{ ...complete, ...event }]);
    const pending = fakeDb({ wch_result_files: [{ ...original, meet: '2019 JR Nationals' }] });
    await expect(context({ db: pending.db }, question)).rejects.toThrow('correction');
  });

  it('keeps a revised file under its retained ID even without a registered hash for either version', async () => {
    const identity = { meet: file.meet, date: file.date, eventId: wchEventId(file.meet, file.date) };
    const { db } = fakeDb({ lifting_results: [complete], wch_result_files: [file] });
    const contentHash = 'changed';
    expect((await context({ db }, ask({ url: URL_A, identity, contentHash, results: file.results }))).event).toEqual({ ...identity, eventId: EVENT });
    await expect(settle({ db }, { file: { ...file, ...identity, contentHash }, rows: [{ ...input, ...identity }] })).rejects.toThrow('wrong event');
  });

  it('keeps the retained ID when a revision replaces the last registered hash before the next companion appears', async () => {
    const edition = verifiedEdition(juniors);
    if (!edition) throw new Error('missing Junior championships');
    const { title: meet, date } = edition;
    const identity = { meet, date, eventId: wchEventId(meet, date) };
    const event = { ...identity, eventId: wchEventId('2019 JR Nationals', date) };
    const prior = { ...file, ...event, contentHash: juniors };
    const { db, rows, docs } = fakeDb({ lifting_results: [{ ...complete, ...event }], wch_result_files: [prior] });
    const initial = docs('lifting_results');
    await settle({ db }, { file: { ...prior, contentHash: 'revised' }, rows: [{ ...complete, ...event }] });
    expect(rows('wch_result_files')).toMatchObject([{ ...event, contentHash: 'revised' }]);
    for (const contentHash of [edition.hashes[1] ?? '', 'other-revision']) {
      const companion = { ...file, url: URL_B, contentHash };
      const question = ask({ identity, contentHash, results: file.results });
      expect(await context({ db }, question)).toEqual({ event, mirrorOf: null, refusal: null });
      await expect(settle({ db }, { file: { ...companion, ...identity }, rows: [{ ...input, ...identity }] })).rejects.toThrow('wrong event');
      const ambiguous = fakeDb({ wch_result_files: [{ ...prior, contentHash: 'revised' }, { ...companion, ...identity, contentHash: 'unregistered' }] });
      await expect(context({ db: ambiguous.db }, question)).rejects.toThrow('multiple Canadian event IDs');
    }
    await settle({ db }, { file: { ...prior, url: URL_B, contentHash: edition.hashes[1] }, rows: [{ ...input, ...event }] });
    expect(docs('lifting_results')).toEqual(initial);
    expect(rows('wch_result_files')).toMatchObject([event, event]);
  });

  it('bounds an exact title and date lookup and rejects a different verified competition under that title', async () => {
    const edition = verifiedEdition(juniors);
    if (!edition) throw new Error('missing Junior championships');
    const { title: meet, date } = edition;
    const identity = { meet, date, eventId: wchEventId(meet, date) };
    const question = ask({ identity, contentHash: juniors });
    const entries = names(WCH_FILES_OF_ONE_KEY_MAX).map((url) => ({ ...file, ...identity, url, contentHash: url }));
    expect((await context({ db: fakeDb({ wch_result_files: entries }).db }, question)).event).toEqual(identity);
    const additional = { ...file, ...identity, contentHash: westerns };
    await expect(context({ db: fakeDb({ wch_result_files: [...entries, additional] }).db }, question)).rejects.toThrow('bounded');
    await expect(context({ db: fakeDb({ wch_result_files: [additional] }).db }, question)).rejects.toThrow('conflicting verified Canadian editions');
  });

  it('refuses to settle across two existing IDs of a verified edition, even when a replay is guarded', async () => {
    const edition = verifiedEdition(westerns);
    if (!edition) throw new Error('missing Westerns');
    const identity = { eventId: wchEventId(edition.title, edition.date), meet: edition.title, date: edition.date };
    const old = { ...file, contentHash: edition.hashes[1] };
    const next = { ...file, ...identity, url: URL_B, contentHash: westerns };
    const { db, rows } = fakeDb({ wch_result_files: [old, next] });
    await expect(context({ db }, ask({ identity, contentHash: westerns }))).rejects.toThrow('multiple Canadian event IDs');
    await expect(settle({ db }, { file: next, rows: [{ ...input, ...identity }], preserve: true })).rejects.toThrow('multiple Canadian event IDs');
    expect(rows('wch_result_files')).toEqual([old, next]);
    expect(rows('lifting_results')).toHaveLength(0);
  });

  it.each([
    { size: 20, allowShrink: false },
    { size: 3, allowShrink: false },
    { size: 3, allowShrink: true },
  ])('keeps every row and its ledger key together when one URL changes both title and verified hash (%j)', async ({ size, allowShrink }) => {
    const edition = verifiedEdition(juniors);
    if (!edition) throw new Error('missing Junior championships');
    const { date, title: meet } = edition;
    const priorTitle = '2019 JR Nationals';
    const eventId = wchEventId(priorTitle, date);
    const identity = { date, meet, eventId: wchEventId(meet, date) };
    const original = names(size).map((name) => ({ ...input, ...resultRow(name), eventId, date, meet: priorTitle }));
    const prior = storedFile(URL_A, names(size), { date, meet: priorTitle, eventId, contentHash: edition.hashes[1] });
    const { db, docs, rows } = fakeDb({ lifting_results: original, wch_result_files: [prior] });
    const initial = docs('lifting_results');
    const revised = storedFile(URL_A, names(size - 1), { date, meet, eventId, contentHash: juniors });
    const decision = await context({ db }, ask({ url: URL_A, identity, contentHash: juniors, results: revised.results }));
    expect(decision).toEqual({ event: { date, meet, eventId }, mirrorOf: null, refusal: null });
    const incoming = original.slice(0, -1).map((row) => ({ ...row, meet }));
    const deleted = allowShrink ? 1 : 0;
    expect(await settle({ db }, { file: revised, rows: incoming, allowShrink })).toEqual({ deleted, status: 'stored' });
    expect(docs('lifting_results')).toEqual(initial.slice(0, size - deleted).map((row) => ({ ...row, meet })));
    expect(rows('wch_result_files')).toMatchObject([{ eventId, meet, results: prior.results.slice(0, size - deleted) }]);
  });

  it('admits a companion scan only under the retained ID after checking its hash and original source', async () => {
    const edition = verifiedEdition(juniors);
    if (!edition) throw new Error('missing Junior championships');
    const { date, title: meet } = edition;
    const contentHash = edition.hashes[1];
    const event = { eventId: wchEventId('2019 JR Nationals', date), date, meet };
    const book = { ...file, ...event, contentHash: juniors };
    const empty = { ...file, url: URL_B, eventId: null, meet: null, results: [], status: 'empty', contentHash };
    const { db, rows } = fakeDb({ lifting_results: [{ ...input, ...event }], wch_result_files: [book, empty] });
    const scan = (eventId: string, source = file.source) => ({
      file: { ...file, ...event, url: URL_B, contentHash, eventId, source },
      rows: [{ ...complete, ...event, eventId }],
      preserve: true,
      verifiedScan: true,
    });
    await expect(settle({ db }, scan(wchEventId(meet, date)))).rejects.toThrow('verified Canadian edition');
    await expect(settle({ db }, scan(EVENT))).rejects.toThrow('verified Canadian edition');
    await expect(settle({ db }, scan(event.eventId, 'qc'))).rejects.toThrow('same source and hash');
    await expect(settle({ db }, scan(event.eventId))).resolves.toEqual({ deleted: 0, status: 'stored' });
    expect(rows('lifting_results')).toEqual([{ ...complete, ...event }]);
  });

  it.each([[false, false], [false, true], [true, false], [true, true]])('guards a revised sheet at its original ID (allowShrink %s, new bytes %s)', async (allowShrink, newBytes) => {
    const edition = verifiedEdition(june);
    if (!edition) throw new Error('missing Junior championships');
    const event = { eventId: wchEventId(edition.title, '2023-06-03'), date: edition.date, meet: edition.title };
    const a = { ...input, ...event };
    const b = { ...input, ...resultRow('Bo Liu'), ...event };
    const original = storedFile(URL_A, [a.name, b.name], { ...event, contentHash: edition.hashes[0] });
    const sibling = { ...file, ...event, url: URL_B, contentHash: edition.hashes[1] };
    const saved = { ...a, bodyWeight: 54.65 };
    const { db, rows } = fakeDb({ lifting_results: [saved, b], wch_result_files: [original, sibling] });
    const contentHash = newBytes ? 'revised-file' : edition.hashes[2] ?? '';
    const revised = { ...original, contentHash };
    const identity = { ...event, eventId: wchEventId(event.meet, event.date) };
    expect(await context({ db }, ask({ url: URL_A, identity, contentHash, results: revised.results }))).toEqual({ event, mirrorOf: null, refusal: null });
    await expect(settle({ db }, { file: { ...revised, ...identity }, rows: [{ ...a, ...identity }, { ...b, ...identity }], allowShrink })).rejects.toThrow('wrong event');
    const change = { snatchBest: 41, total: 101 };
    await expect(settle({ db }, { file: revised, rows: [{ ...a, ...change }, b], allowShrink })).rejects.toThrow('conflicting');
    expect(rows('lifting_results')).toEqual([saved, b]);
    expect(rows('wch_result_files')).toEqual([original, sibling]);
    await expect(settle({ db }, { file: revised, rows: [a, { ...b, ...change }], allowShrink })).resolves.toMatchObject({ deleted: 0 });
    expect(rows('lifting_results')).toEqual([saved, { ...b, ...change }]);
  });

  it('guards a shared score when adding a new sheet with pruning enabled, and still prunes rows unique to the revised sheet', async () => {
    const { db, rows } = fakeDb({ lifting_results: [complete], wch_result_files: [file] });
    const sibling = { ...file, url: URL_B, contentHash: 'another' };
    await expect(settle({ db }, { file: sibling, rows: [{ ...input, total: 102, cjBest: 62 }], allowShrink: true })).rejects.toThrow('conflicting');
    const solo = names(12).map((name) => ({ ...input, ...resultRow(name) }));
    await settle({ db }, { file: storedFile(URL_B, [ann.name, ...names(12)]), rows: [input, ...solo] });
    await expect(settle({ db }, { file: sibling, rows: [input], allowShrink: true })).resolves.toMatchObject({ deleted: 12 });
    expect(rows('lifting_results')).toEqual([complete]);
  });

  it('does not restore an earlier province after revised evidence conflicts', async () => {
    const { db, rows } = fakeDb({ lifting_results: [{ ...complete, wchProvince: 'Québec', wchBirthYear: 2005 }] });
    await settle({ db }, { file, rows: [{ ...input, wchAffiliationConflict: true }], preserve: true });
    await settle({ db }, { file, rows: [{ ...input, wchProvince: 'Québec' }], preserve: true });
    expect(rows('lifting_results')).toHaveLength(1);
    expect(rows('lifting_results')[0]).toMatchObject({ ...complete, wchAffiliationConflict: true });
    expect(rows('lifting_results')[0]?.wchProvince).toBeUndefined();
    expect(rows('lifting_results')[0]?.wchBirthYear).toBeUndefined();
  });

  it.each([
    { wchProvince: 'Ontario', wchBirthYear: 2005 },
    { wchProvince: 'Québec', wchBirthYear: 2004 },
  ])('suppresses disputed affiliations between matching publications in either order and on replay (%j)', async (other) => {
    const first = { wchProvince: 'Québec', wchBirthYear: 2005 };
    const companion = { ...complete, ...resultRow('Pat Lee') };
    const second = storedFile(URL_B, [ann.name, companion.name]);
    for (const [a, b] of [[first, other], [other, first]]) {
      const { db, rows } = fakeDb({});
      const publication = { file, rows: [{ ...complete, ...a }], preserve: true };
      await settle({ db }, publication);
      await settle({ db }, { file: second, rows: [{ ...input, ...b }, companion], preserve: true });
      await settle({ db }, publication);
      expect(rows('lifting_results')).toEqual([{ ...complete, wchAffiliationConflict: true }, companion]);
      expect(rows('wch_result_files')).toHaveLength(2);
    }
  });

  it.each([
    { bodyWeight: 55.3, snatch1: 42, snatch2: 48, snatch3: 50, snatchBest: 50, cj1: 60, cj2: 65, cj3: 70, cjBest: 70, total: 120 },
    { snatch1: 35, snatch2: 38, snatch3: 39, snatchBest: 39, total: 99 },
    { snatch1: -38 },
    { bodyWeight: 55.3 },
  ])('stops a different file from replacing a plausible performance during a guarded replay (%j)', async (change) => {
    const { db, rows } = fakeDb({});
    await settle({ db }, { file, rows: [complete], preserve: true });
    const other = storedFile(URL_B, [ann.name]);
    await expect(settle({ db }, { file: other, rows: [{ ...complete, ...change }], preserve: true })).rejects.toThrow('conflicting');
    expect(rows('lifting_results')).toEqual([complete]);
    expect(rows('wch_result_files')).toHaveLength(1);
  });

  it.each([
    [57.6, 58],
    [58, 57.6],
  ])('keeps the precise weigh-in across rounded and exact sheets (%s, %s)', async (a, b) => {
    const { db, rows } = fakeDb({});
    await settle({ db }, { file, rows: [{ ...complete, bodyWeight: a }], preserve: true });
    await settle({ db }, { file: storedFile(URL_B, [ann.name]), rows: [{ ...complete, bodyWeight: b }], preserve: true });
    expect(rows('lifting_results')).toEqual([{ ...complete, bodyWeight: 57.6 }]);
  });

  it('requires the same file, verified hash and matching snatch rank to repair a rank mistaken for an attempt', async () => {
    const mistaken = { ...complete, cj1: 2 };
    const { db, rows } = fakeDb({ lifting_results: [mistaken] });
    await settle({ db }, { file });
    const batch = { file, rows: [complete], preserve: true, snatchRanks: [2] };
    for (const change of [{ snatchRanks: [null] }, { snatchRanks: [3] }, { file: { ...file, contentHash: 'changed' } }, { file: storedFile(URL_B, [ann.name]) }]) {
      await expect(settle({ db }, { ...batch, ...change })).rejects.toThrow('conflicting Canadian attempts');
      expect(rows('lifting_results')).toEqual([mistaken]);
    }
    await settle({ db }, batch);
    expect(rows('lifting_results')).toEqual([complete]);
  });

  it('checks the previous division’s rank before relabeling a dual-entry lift and keeps the original ID', async () => {
    const senior = { ...complete, age: "Senior Women's 58kg", cj1: 2 };
    const junior = { ...complete, age: "Junior Women's 58kg" };
    const { db, rows, docs } = fakeDb({ lifting_results: [senior] });
    const id = docs('lifting_results')[0]?._id;
    const book = (age: string) => ({ ...file, results: [{ name: ann.name, age }] });
    await settle({ db }, { file: book(senior.age) });
    const draft = storedResults([lifter(ann.name, 'JR F 58', { snatchRank: 1 }), lifter(ann.name, 'SR F 58', { snatchRank: 2 })], ann);
    const batch = { file: book(junior.age), rows: [junior], preserve: true, snatchRanks: draft.map((row) => row.snatchRank ?? null) };
    await settle({ db }, batch);
    await settle({ db }, batch);
    expect(rows('lifting_results')).toEqual([junior]);
    expect(docs('lifting_results')[0]?._id).toBe(id);
    expect(rows('wch_result_files')[0]?.results).toEqual(book(junior.age).results);
  });

  it.each([[2, undefined], [3, 2], [null, 2]])('clears a spurious CJ1 on a blank cell only with a verified matching rank (%s)', async (rank, expected) => {
    const { db, rows } = fakeDb({ lifting_results: [{ ...complete, cj1: 2 }] });
    await settle({ db }, { file });
    const corrected = { ...complete, cj1: undefined };
    await settle({ db }, { file, rows: [corrected], preserve: true, snatchRanks: [rank ?? null] });
    expect(rows('lifting_results')).toEqual([{ ...corrected, cj1: expected }]);
  });

  it('can remove a whole column of verified ranks while retaining real attempts in the same batch', async () => {
    const entries = names(7).map((name, index) => ({ ...complete, ...resultRow(name), cj1: index === 6 ? -57 : index + 1 }));
    const publication = storedFile(URL_A, entries.map((row) => row.name));
    const corrected = entries.map(({ cj1: _first, ...rest }) => rest);
    const batch = { file: publication, rows: corrected, preserve: true, snatchRanks: entries.map((_, index) => index + 1) };
    for (const contentHash of [publication.contentHash, 'changed']) {
      const { db, rows } = fakeDb({ lifting_results: entries });
      await settle({ db }, { file: publication });
      await settle({ db }, { ...batch, file: { ...publication, contentHash } });
      expect(rows('lifting_results')).toEqual(contentHash === publication.contentHash ? [...corrected.slice(0, 6), entries[6]] : entries);
    }
  });

  it('does not restore an old complete series that contradicts the verified best', async () => {
    const contradicted = { ...complete, snatch1: 35, snatch2: 38, snatch3: -40 };
    const { db, rows } = fakeDb({ lifting_results: [contradicted] });
    await settle({ db }, { file });
    await expect(settle({ db }, { file, rows: [contradicted], preserve: true })).rejects.toThrow('inconsistent');
    await settle({ db }, { file, rows: [input], preserve: true });
    expect(rows('lifting_results')[0]).not.toHaveProperty('snatch3');
    expect(rows('lifting_results')[0]).toMatchObject({ ...input, cj1: -57, cj2: 60, cj3: -63 });
  });

  it('previews the exact duplicate IDs and removes only the verified annotated copy and its reference', async () => {
    const alias = { ...complete, ...resultRow('Lee Ann Female') };
    const other = { ...alias, federation: 'USAW' };
    const { db, docs, rows } = fakeDb({ lifting_results: [complete, alias, other] });
    await settle({ db }, { file: storedFile(URL_A, [ann.name, alias.name]) });
    const [keep, remove] = docs('lifting_results');
    const pair = { keep: keep?._id, keepName: ann.name, remove: remove?._id, expected: alias };
    const group = { url: URL_A, contentHash: file.contentHash, pairs: [pair] };
    await expect(removeCopies({ db }, { files: [group], dryRun: true })).resolves.toEqual({ verified: 1, deleted: 0 });
    expect(rows('lifting_results')).toEqual([complete, alias, other]);
    await expect(removeCopies({ db }, { files: [{ ...group, pairs: [pair, pair] }], dryRun: false })).rejects.toThrow('exactly one pair');
    await expect(removeCopies({ db }, { files: [{ ...group, contentHash: 'changed' }], dryRun: false })).rejects.toThrow('since verification');
    await expect(removeCopies({ db }, { files: [group], dryRun: false })).resolves.toEqual({ verified: 1, deleted: 1 });
    expect(rows('lifting_results')).toEqual([complete, other]);
    expect(rows('wch_result_files')[0]?.results).toEqual(file.results);
    await expect(removeCopies({ db }, { files: [group], dryRun: false })).rejects.toThrow('no longer match');
  });

  it.each([{ snatch1: -38 }, { age: "Junior Women's 58kg" }, { federation: 'BWL' }, { name: 'Doe Ann Female' }, { nameKey: 'changed' }, { lifterId: 'already-linked' }])(
    'aborts the entire copy cleanup if another pair changed (%j)',
    async (difference) => {
      const other = { ...complete, eventId: EVENT + '2' };
      const a = { ...complete, ...resultRow('Lee Ann Female') };
      const b = { ...a, eventId: other.eventId };
      const { db, rows, docs } = fakeDb({ lifting_results: [complete, a, other, { ...b, ...difference }] });
      const files = [];
      for (const [index, url, expected] of [
        [0, URL_A, a],
        [2, URL_B, b],
      ] as const) {
        const entry = storedFile(url, [ann.name, expected.name], { eventId: expected.eventId });
        await settle({ db }, { file: entry });
        const [keep, remove] = docs('lifting_results').slice(index);
        files.push({ url, contentHash: entry.contentHash, pairs: [{ keep: keep?._id, keepName: ann.name, remove: remove?._id, expected }] });
      }
      await expect(removeCopies({ db }, { files, dryRun: false })).rejects.toThrow('no longer match');
      expect(rows('lifting_results')).toHaveLength(4);
      expect(rows('wch_result_files')[0]?.results).toHaveLength(2);
    },
  );

  it('does not remove even a matching pair if both are missing attempts', async () => {
    const alias = { ...ann, ...resultRow('Lee Ann Female') };
    const { db, docs, rows } = fakeDb({ lifting_results: [ann, alias] });
    await settle({ db }, { file: storedFile(URL_A, [ann.name, alias.name]) });
    const [keep, remove] = docs('lifting_results');
    const pair = { keep: keep?._id, keepName: ann.name, remove: remove?._id, expected: alias };
    const group = { url: URL_A, contentHash: file.contentHash, pairs: [pair] };
    await expect(removeCopies({ db }, { files: [group], dryRun: false })).rejects.toThrow('no longer match');
    expect(rows('lifting_results')).toEqual([ann, alias]);
  });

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

  it.each([
    [true, 57.6],
    [false, 57.6],
    [true, 58],
    [false, 58],
  ] as const)('counts one performance across age group files (junior first %s, summary weight %s)', async (juniorFirst, bodyWeight) => {
    const { db, rows } = fakeDb({});
    const junior = { ...input, age: "Junior Women's 58kg", bodyWeight };
    const senior = { ...ann, age: "Senior Women's 58kg", bodyWeight: 57.6 };
    const result = (age: string) => [{ name: ann.name, age }];
    const one = { file: storedFile(URL_A, [], { results: result(junior.age) }), rows: [junior] };
    const two = { file: storedFile(URL_B, [], { results: result(senior.age) }), rows: [senior] };
    const order = juniorFirst ? [one, two] : [two, one];
    for (const batch of [...order, ...order]) await settle({ db }, { ...batch, preserve: true });
    expect(rows('lifting_results')).toEqual([expect.objectContaining({ ...senior, age: junior.age })]);
    expect(rows('wch_result_files').map((f) => f.results)).toEqual([result(junior.age), result(junior.age)]);
  });

  it.each([{ bodyWeight: 56 }, { bodyWeight: 57.7 }, { snatchBest: 39, cjBest: 61 }, { bodyWeight: undefined }, { snatch1: 35 }, { bodyWeight: 58, cj1: 57 }])(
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

  it.each(['Lee Ann inv.', 'Lee Ann à venir', 'Lee Ann', 'Yes Ann Lee'])('repairs a known annotation or reversed name (%s) only for matching lifts', async (name) => {
    const stored = { ...ann, name, nameKey: name.toLowerCase() };
    for (const snatch1 of [38, -38]) {
      const { db, rows, docs } = fakeDb({ lifting_results: [stored] });
      const id = docs('lifting_results')[0]?._id;
      await settle({ db }, { file: storedFile(URL_A, [name]) });
      await settle({ db }, { file, rows: [{ ...ann, snatch1 }], preserve: true });
      if (snatch1 === 38) {
        expect(docs('lifting_results')).toEqual([expect.objectContaining({ ...ann, _id: id })]);
        expect(rows('wch_result_files')[0]?.results).toEqual(file.results);
      } else {
        expect(rows('lifting_results')).toHaveLength(2);
        expect(rows('lifting_results')[0]).toMatchObject(stored);
      }
    }
  });

  it('repairs many names in an unchanged file on a normal retry without authorizing any deletion', async () => {
    const incoming = names(11).map((name) => ({ ...ann, name, nameKey: name.toLowerCase() }));
    const previous = incoming.map((row) => ({ ...row, name: row.name + ' Inv', nameKey: row.nameKey + ' inv' }));
    const { db, docs, rows } = fakeDb({ lifting_results: previous });
    const ids = docs('lifting_results').map((r) => r._id);
    await settle(
      { db },
      {
        file: storedFile(
          URL_A,
          previous.map((row) => row.name),
        ),
      },
    );
    const next = storedFile(
      URL_A,
      incoming.map((row) => row.name),
    );
    const identity = { eventId: EVENT, meet: file.meet, date: file.date };
    const question = ask({ identity, results: next.results, url: URL_A, contentHash: next.contentHash });
    expect((await context({ db }, { ...question, contentHash: 'different' })).refusal).toContain('refusing to delete 11');
    expect((await context({ db }, question)).refusal).toBeNull();
    await expect(settle({ db }, { file: next, rows: incoming })).resolves.toEqual({ deleted: 0, status: 'stored' });
    expect(docs('lifting_results').map((r) => r._id)).toEqual(ids);
    expect(rows('lifting_results')).toEqual(incoming);
    expect(rows('wch_result_files')[0]?.results).toEqual(next.results);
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

  it('requires the exact published title and date when correcting an already dated event', async () => {
    const edition = WCH_EDITIONS[0];
    if (!edition) throw new Error('missing verified results');
    const contentHash = edition.hashes[0];
    const { db, rows } = fakeDb({ lifting_results: [ann] });
    await settle({ db }, { file: { ...file, contentHash } });
    for (const change of [
      { meet: edition.title, date: file.date },
      { meet: file.meet, date: edition.date },
    ]) {
      const next = { ...file, contentHash, ...change };
      await expect(settle({ db }, { file: next, rows: [{ ...input, ...change }], preserve: true })).rejects.toThrow('unverified change');
      expect(rows('lifting_results')).toEqual([ann]);
    }
    const change = { meet: edition.title, date: edition.date };
    await settle({ db }, { file: { ...file, contentHash, ...change }, rows: [{ ...input, ...change }], preserve: true });
    expect(rows('lifting_results')[0]).toMatchObject({ ...ann, ...change });
  });

  it('refuses a correction before changing either ledger entry or any results when a sibling verifies another meet', async () => {
    const senior = WCH_EDITIONS.find((entry) => entry.title === '2026 Canadian Senior Championships');
    const masters = WCH_EDITIONS.find((entry) => entry.title === '2026 Canadian Masters Championships');
    if (!senior || !masters) throw new Error('missing verified Canadian championships');
    const { db, rows } = fakeDb({ lifting_results: [ann, resultRow('Bea Cho')] });
    const first = { ...file, contentHash: senior.hashes[0] };
    await settle({ db }, { file: first });
    await settle({ db }, { file: storedFile(URL_B, ['Bea Cho'], { contentHash: masters.hashes[0] }) });
    const before = structuredClone(rows('wch_result_files'));
    const correction = { meet: senior.title, date: senior.date };
    await expect(settle({ db }, { file: { ...first, ...correction }, rows: [{ ...input, ...correction }], preserve: true })).rejects.toThrow('conflicting verified Canadian editions');
    expect(rows('wch_result_files')).toEqual(before);
    expect(rows('lifting_results')).toEqual([ann, resultRow('Bea Cho')]);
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

  it.each([true, false])('keeps a verified lift on a zero total when a later summary omits it (has attempts %s)', async (hasAttempts) => {
    const missed = { ...input, cj1: -70, cj2: -70, cj3: -70, cjBest: 0, total: 0 };
    const previous = { ...missed, snatchBest: 60, ...(hasAttempts ? { snatch1: 60, snatch2: -65, snatch3: -65 } : {}) };
    const { db, rows } = fakeDb({ lifting_results: [previous] });
    const blank = { ...missed, snatchBest: 0 };
    await settle({ db }, { file, rows: [blank], preserve: true });
    expect(rows('lifting_results')).toEqual([expect.objectContaining(previous)]);
    await expect(settle({ db }, { file, rows: [{ ...blank, snatch1: -60 }], preserve: true })).rejects.toThrow('recorded best');
    expect(rows('lifting_results')).toEqual([expect.objectContaining(previous)]);
  });

  it('checks the jump between attempts only after a summary recovers the entire signed series', async () => {
    const summary = { ...input, snatchBest: 60, cjBest: 75, total: 135 };
    const detailed = { ...summary, snatch1: 35, snatch2: 55, snatch3: 60, cj1: 70, cj2: 75, cj3: -80 };
    const { db, rows } = fakeDb({});
    await settle({ db }, { file, rows: [detailed] });
    await settle({ db }, { file, rows: [summary], preserve: true });
    expect(rows('lifting_results')).toEqual([expect.objectContaining(detailed)]);
    await expect(settle({ db }, { file, rows: [{ ...summary, snatch2: -55 }], preserve: true })).rejects.toThrow('conflicting Canadian attempts');
    expect(rows('lifting_results')).toEqual([expect.objectContaining(detailed)]);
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
    expect(
      rows('lifting_results')
        .map((row) => row.name)
        .sort(),
    ).toEqual(['Ann Lee', 'Bea Cho']);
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

  it('keeps dated competitions within one results book separate when the date and performances match', async () => {
    const hash = 'af99e00754bc6616e651093c703f041de3148b5be55b5c2f9c8849fd497711af';
    const date = '2019-03-30';
    const event = (meet: string) => ({ eventId: wchEventId(meet, date), meet, date });
    const westerns = event('2019 Western Canadian Championships');
    const atlantic = event('2019 Atlantic Cup');
    const contentHash = hash + '#page=4';
    const previous = storedFile(URL_A, lifters.map((row) => row.name), { ...westerns, contentHash: hash });
    const earlier = lifters.map(({ name, total }) => stored(name, total, { ...westerns, snatchBest: 40, cjBest: total - 40 }));
    const { db } = fakeDb({ wch_result_files: [previous], lifting_results: earlier });
    const request = ask({ url: URL_A + '#page=4', identity: atlantic, contentHash, window: { from: date, to: date }, sample: sampleOf(lifters), preserve: true });
    expect((await context({ db }, request)).event).toEqual(atlantic);
    const wrong = { ...previous, url: request.url, contentHash };
    await expect(settle({ db }, { file: wrong, rows: earlier, preserve: true })).rejects.toThrow('unverified change');
  });

  it('keeps two independently verified editions separate even when their performances match', async () => {
    const edition = (date: string) => {
      const found = WCH_EDITIONS.find((e) => e.date === date);
      const contentHash = found?.hashes[0];
      if (!found || !contentHash) throw new Error('missing test edition');
      const identity = { eventId: wchEventId(found.title, date), meet: found.title, date };
      return { contentHash, identity };
    };
    const earlier = edition('2021-03-07');
    const later = edition('2021-03-14');
    const batch = (url: string, contentHash: string, identity: NonNullable<Known>) => ({
      file: storedFile(
        url,
        lifters.map((row) => row.name),
        { ...identity, contentHash },
      ),
      rows: lifters.map(({ name, total }) => stored(name, total, { ...identity, snatchBest: 40, cjBest: total - 40 })),
      preserve: true,
    });
    const { db, rows } = fakeDb({});
    await settle({ db }, batch(URL_A, earlier.contentHash, earlier.identity));
    const window = { from: earlier.identity.date, to: later.identity.date };
    const answer = await context({ db }, ask({ ...later, window, sample: sampleOf(lifters), preserve: true }));
    expect(answer.event).toEqual(later.identity);
    await expect(settle({ db }, batch(URL_B, later.contentHash, earlier.identity))).rejects.toThrow('unverified change');
    await expect(settle({ db }, batch(URL_B, later.contentHash, { ...later.identity, eventId: earlier.identity.eventId }))).rejects.toThrow('wrong event');
    await settle({ db }, batch(URL_B, later.contentHash, later.identity));
    expect(rows('lifting_results')).toHaveLength(lifters.length * 2);
  });

  it('finds the stored meet that holds enough of the file’s lifters with the same category and total', async () => {
    const { db } = fakeDb({ lifting_results: lifters.map(({ name, total }) => stored(name, total)) });
    const answer = await context(
      { db },
      ask({ sample: sampleOf(lifters), window: yearWindow, identity: { eventId: 'wch-20260000-ffffffff', meet: 'Spring Open', date: '2026-06-30' } }),
    );
    expect(answer.event).toEqual({ eventId: EVENT, meet: '2026 Spring Open', date: '2026-04-12' });
  });

  it('uses a corrected legacy ID to date a second file only with a stored, verified title and date', async () => {
    const edition = WCH_EDITIONS[0];
    if (!edition) throw new Error('missing verified results');
    const year = edition.date.slice(0, 4);
    const event = { eventId: `wch-${year}0000-00000001`, meet: edition.title, date: edition.date };
    const window = { from: `${year}-01-01`, to: `${year}-12-31` };
    const question = ask({ sample: sampleOf(lifters), window, identity: null });
    for (const extra of [{}, { contentHash: 'other' }, { date: '2001-01-01' }, { meet: 'Unrelated' }, { status: 'unreadable' }]) {
      const file = storedFile(URL_A, lifters.map((row) => row.name), { ...event, contentHash: edition.hashes[0], ...extra });
      const { db } = fakeDb({ lifting_results: lifters.map(({ name, total }) => stored(name, total, event)), wch_result_files: [file] });
      expect((await context({ db }, question)).event).toEqual(Object.keys(extra).length === 0 ? event : null);
    }
  });

  it('does not use its own unverified legacy date to resolve an undated file', async () => {
    const eventId = 'wch-20260000-00000001';
    const { db, rows } = fakeDb({ lifting_results: lifters.map(({ name, total }) => stored(name, total, { eventId })) });
    const file = storedFile(
      URL_A,
      lifters.map((row) => row.name),
      { eventId },
    );
    await settle({ db }, { file });
    const question = ask({ url: URL_A, sample: sampleOf(lifters), window: yearWindow, identity: null, preserve: true });
    expect((await context({ db }, question)).event).toBeNull();
    await settle({ db }, { file: { ...file, status: 'unreadable', error: 'unverified date' }, preserve: true });
    expect(rows('wch_result_files')[0]).toMatchObject({ status: 'unreadable', results: file.results });
    expect(rows('lifting_results')).toHaveLength(lifters.length);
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
