import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getFunctionName } from 'convex/server';
import { deleteUnlistedWchResults, forgetWchResultFile, settleWchResultFile, upsertLiftingResults, wchFileContext, wchResultFiles, wchResultFileUrls } from '../../convex/ingest';
import { backfill, reset, run } from '../../convex/scrapers/wchResults';
import { describeFailure } from '../../convex/lib/cronAlerts';
import { NOT_REACHED } from '../../convex/scrapers/lib/budget';
import type { TableLine } from '../../convex/scrapers/parse/owlcms';
import * as books from '../../convex/scrapers/parse/wchBooks';
import type { ResultFile } from '../../convex/scrapers/wchListings';
import { fakeMutationCtx, handlerOf } from '../fakeDb';
import { WCH_SOURCES } from '../../convex/lib/wch';
import { JOBS } from '../../convex/cronJobs';

jest.mock('../../convex/lib/history', () => ({ writeHistories: jest.fn() }));
jest.mock('../../convex/lib/views', () => ({ bumpVersion: jest.fn() }));
jest.mock('../../convex/views', () => ({ scheduleRefresh: jest.fn() }));

const mockListFiles = jest.fn<Promise<ResultFile[]>, [string]>();
jest.mock('../../convex/scrapers/wchListings', () => ({
  listFiles: (source: string) => mockListFiles(source),
}));

const mockBytes = jest.fn<Promise<Uint8Array>, [string]>();
jest.mock('../../convex/scrapers/lib/http', () => ({
  ...jest.requireActual('../../convex/scrapers/lib/http'),
  fetchBytes: (url: string) => mockBytes(url),
  fetchText: jest.fn(),
}));

const mockPages = new Map<string, TableLine[]>();
jest.mock('../../convex/scrapers/lib/pdf', () => ({
  pdfRunLines: async (bytes: Uint8Array) => {
    const lines = mockPages.get(new TextDecoder().decode(bytes)) ?? [];
    return [lines.map((line) => ({ text: line.map((cell) => cell.text).join(' '), runs: line.map((cell) => ({ ...cell, end: cell.x })) }))];
  },
}));

const lines = (name: string): TableLine[] => JSON.parse(readFileSync(join(__dirname, 'fixtures', name), 'utf8'));
const pdf = (key: string, table: TableLine[]) => {
  mockPages.set(`%PDF-${key}`, table);
  return new TextEncoder().encode(`%PDF-${key}`);
};

const SPRING = 'https://bcweightlifting.ca/wp-content/uploads/2026_Spring_Open_Results.pdf';
const MASTERS = 'https://wchm.ca/wp-content/uploads/w26.pdf';
const MASTERS_COPY = 'https://www.onweightlifting.ca/masters-copy.pdf';

const listing = (source: string, url: string, title: string, date: string | null): ResultFile => ({ source, url, title, date, format: 'pdf' }) as ResultFile;

const HANDLERS: Record<string, unknown> = {
  'ingest:wchResultFiles': wchResultFiles,
  'ingest:wchFileContext': wchFileContext,
  'ingest:settleWchResultFile': settleWchResultFile,
  'ingest:upsertLiftingResults': upsertLiftingResults,
  'ingest:wchResultFileUrls': wchResultFileUrls,
  'ingest:forgetWchResultFile': forgetWchResultFile,
  'ingest:deleteUnlistedWchResults': deleteUnlistedWchResults,
};

function actionCtx() {
  const store = fakeMutationCtx();
  const dispatch = (ref: unknown, args: unknown) => {
    const name = getFunctionName(ref as never);
    const handler = HANDLERS[name];
    if (handler === undefined) throw new Error(`unexpected call to ${name}`);
    return handlerOf(handler)(store.ctx, args);
  };
  return { ...store, ctx: { runQuery: dispatch, runMutation: dispatch, scheduler: store.ctx.scheduler } };
}

const springLines = lines('owlcms-bc-spring-open-2026-lines.json');
const mastersLines = lines('owlcms-wchm-masters-2026-lines.json');

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  mockListFiles.mockReset();
  mockBytes.mockReset();
  mockPages.clear();
});
afterEach(() => jest.restoreAllMocks());

const runJob = (ctx: unknown, args: Record<string, unknown> = {}) => handlerOf<Record<string, unknown>, { files: number; stored: number }>(run)(ctx, args);

describe('wch-results run', () => {
  it.each(['Function execution timed out (maximum duration: 1s)', 'Your request timed out performing too many system operations.'])(
    'retries an aborted write once without downloading it again (%s)',
    async (message) => {
      mockListFiles.mockResolvedValue([listing('bc', SPRING, '2026 Spring Open', '2026-04-12')]);
      mockBytes.mockResolvedValue(pdf('spring', springLines));
      const { ctx, rows } = actionCtx();
      const write = jest.spyOn(ctx, 'runMutation').mockRejectedValueOnce(new Error(message));
      await expect(runJob(ctx, { sources: ['bc'] })).resolves.toEqual({ files: 1, stored: 1 });
      expect(write).toHaveBeenCalledTimes(2);
      expect(mockBytes).toHaveBeenCalledTimes(1);
      expect(rows('lifting_results')).toHaveLength(6);
      expect(rows('wch_result_files')).toHaveLength(1);
    },
  );

  it.each([
    ['Function execution timed out', 2],
    ['invalid Canadian results batch', 1],
  ] as const)('reports persistent failures without an unbounded retry (%s)', async (message, attempts) => {
    mockListFiles.mockResolvedValue([listing('bc', SPRING, '2026 Spring Open', '2026-04-12')]);
    mockBytes.mockResolvedValue(pdf('spring', springLines));
    const { ctx, rows } = actionCtx();
    const write = jest.spyOn(ctx, 'runMutation').mockRejectedValue(new Error(message));
    await expect(runJob(ctx, { sources: ['bc'] })).rejects.toThrow(message);
    expect(write).toHaveBeenCalledTimes(attempts);
    expect(rows('lifting_results')).toHaveLength(0);
  });

  it('stores each listed file once, under its meet, and skips a byte-identical copy', async () => {
    mockListFiles.mockImplementation(async (source) =>
      source === 'bc'
        ? [listing('bc', SPRING, '2026 Spring Open', '2026-04-12')]
        : [listing('masters', MASTERS, '2026 Canadian Masters Championships', '2026-06-01'), listing('masters', MASTERS_COPY, 'Masters (copy)', '2026-06-01')],
    );
    const springBytes = pdf('spring', springLines);
    const mastersBytes = pdf('masters', mastersLines);
    mockBytes.mockImplementation(async (url) => (url === SPRING ? springBytes : mastersBytes));
    const { ctx, rows } = actionCtx();

    expect(await runJob(ctx)).toEqual({ files: 3, stored: 2 });

    const results = rows('lifting_results');
    expect(results).toHaveLength(6 + 5);
    expect(results.every((row) => row.federation === 'WCH' && row.adaptive === false)).toBe(true);
    expect(results.find((row) => row.name === 'Charlotte Agtarap')).toMatchObject({ meet: '2026 Spring Open', date: '2026-04-12', age: "Junior Women's 58kg", cj3: -70, total: 117 });
    expect(results.find((row) => row.name === 'Micah Cabanlig')).toMatchObject({ meet: '2026 Canadian Masters Championships', age: "Masters (30-34) Women's 57kg" });
    expect(new Set(results.map((row) => row.eventId)).size).toBe(2);
    expect(rows('wch_result_files').map((file) => [file.url, file.status]).sort()).toEqual(
      [
        [MASTERS, 'stored'],
        [MASTERS_COPY, 'mirror'],
        [SPRING, 'stored'],
      ].sort(),
    );
  });

  it('retires private and international links on first sight without a nightly alert', async () => {
    const drive = 'https://drive.google.com/uc?export=download&id=unshared';
    mockListFiles.mockResolvedValue([listing('on', drive, 'Open', '2025-05-31'), listing('qc', 'https://iwf.sport/results.pdf', 'Worlds', '2024-12-01')]);
    mockBytes.mockResolvedValue(new TextEncoder().encode('<html><title>Sign in - Google Accounts</title></html>'));
    const { ctx, rows } = actionCtx();
    await expect(runJob(ctx)).resolves.toEqual({ files: 2, stored: 0 });
    await expect(runJob(ctx)).resolves.toEqual({ files: 0, stored: 0 });
    expect(mockBytes).toHaveBeenCalledTimes(1);
    expect(rows('wch_result_files').map((row) => [row.status, row.attempts])).toEqual([
      ['unreadable', 1],
      ['unreadable', 1],
    ]);
  });

  it('reads an old meet once, a recent one again each night, and a file it could not download again', async () => {
    mockListFiles.mockImplementation(async (source) =>
      source === 'bc' ? [listing('bc', SPRING, '2026 Spring Open', '2026-04-12'), listing('bc', MASTERS, 'Recent Open', new Date().toISOString().slice(0, 10))] : [],
    );
    const springBytes = pdf('spring', springLines);
    mockBytes.mockImplementation(async (url) => {
      if (url === SPRING) return springBytes;
      throw new Error('HTTP 503');
    });
    const { ctx } = actionCtx();
    const first = await runJob(ctx).catch((error: unknown) => error);
    expect(describeFailure(first).failedSources).toEqual([MASTERS]);
    mockBytes.mockClear();
    await runJob(ctx).catch(() => undefined);
    expect(mockBytes.mock.calls.map(([url]) => url)).toEqual([MASTERS]);
  });

  it('names a file that is neither a PDF nor a workbook, and a listing it could not read, and stores the rest', async () => {
    mockListFiles.mockImplementation(async (source) => {
      if (source === 'masters') throw new Error('HTTP 406');
      return [listing('bc', SPRING, '2026 Spring Open', '2026-04-12'), listing('bc', MASTERS, 'Drive page', '2026-04-12')];
    });
    const springBytes = pdf('spring', springLines);
    mockBytes.mockImplementation(async (url) => (url === SPRING ? springBytes : new TextEncoder().encode('<!DOCTYPE html>')));
    const { ctx, rows } = actionCtx();
    const failure = describeFailure(await runJob(ctx).catch((error: unknown) => error));
    expect(failure.failedSources).toEqual([MASTERS, 'listing masters']);
    expect(failure.error).toContain('not a PDF or workbook');
    expect(rows('lifting_results')).toHaveLength(6);
  });

  it('reads only the files asked for, and refuses a file no listing links', async () => {
    mockListFiles.mockImplementation(async (source) => (source === 'bc' ? [listing('bc', SPRING, '2026 Spring Open', '2026-04-12')] : []));
    const springBytes = pdf('spring', springLines);
    mockBytes.mockResolvedValue(springBytes);
    const { ctx } = actionCtx();
    await runJob(ctx);
    mockBytes.mockClear();
    await expect(runJob(ctx, { only: [SPRING] })).resolves.toEqual({ files: 1, stored: 1 });
    expect(mockBytes).toHaveBeenCalledTimes(1);
    const failure = describeFailure(await runJob(ctx, { only: ['https://example.test/gone.pdf'] }).catch((error: unknown) => error));
    expect(failure.failedSources).toEqual(['https://example.test/gone.pdf']);
  });

  it.each(['#page=4', '#sheet=2'])('retries only a requested part of a combined file (%s)', async (suffix) => {
    const link = SPRING + suffix;
    const original = listing('bc', SPRING, '2026 Spring Open', '2026-04-12');
    mockListFiles.mockResolvedValue([original]);
    mockBytes.mockResolvedValue(pdf('spring', springLines));
    const read = books.readWchBook;
    jest.spyOn(books, 'readWchBook').mockImplementation((file, hash, pages) => [
      ...read(file, hash, pages),
      ...read({ ...file, url: link }, hash + suffix, pages),
    ]);
    const { ctx, rows } = actionCtx();
    await expect(runJob(ctx, { sources: ['bc'], only: [link], allowShrink: true })).resolves.toEqual({ files: 1, stored: 1 });
    expect(mockBytes).toHaveBeenCalledWith(SPRING);
    expect(rows('wch_result_files')).toEqual([expect.objectContaining({ url: link })]);
    const missing = SPRING + '#page=999';
    const failure = describeFailure(await runJob(ctx, { sources: ['bc'], only: [missing] }).catch((error: unknown) => error));
    expect(failure.failedSources).toEqual([missing]);
    expect(rows('wch_result_files')).toHaveLength(1);
  });

  it('refuses a re-read that would delete most of what a file stored before writing any of its new rows', async () => {
    mockListFiles.mockImplementation(async (source) => (source === 'bc' ? [listing('bc', SPRING, '2026 Spring Open', '2026-04-12')] : []));
    const springBytes = pdf('spring', springLines);
    const mastersBytes = pdf('masters', mastersLines);
    mockBytes.mockResolvedValue(springBytes);
    const { ctx, rows } = actionCtx();
    await runJob(ctx);
    const before = rows('lifting_results').map((row) => [row.eventId, row.name]);
    mockBytes.mockResolvedValue(mastersBytes);
    const failure = describeFailure(await runJob(ctx, { only: [SPRING] }).catch((error: unknown) => error));
    expect(failure.error).toContain('refusing to delete 6 of the 6 results');
    expect(failure.error).toContain(JSON.stringify({ sources: ['bc'], only: [SPRING], allowShrink: true }));
    expect(rows('lifting_results').map((row) => [row.eventId, row.name])).toEqual(before);
    expect(rows('wch_result_files')).toEqual([expect.objectContaining({ url: SPRING, status: 'stored', results: expect.arrayContaining([expect.anything()]) })]);
    await expect(runJob(ctx, { only: [SPRING], allowShrink: true })).resolves.toEqual({ files: 1, stored: 1 });
    expect(rows('lifting_results').map((row) => row.name)).toHaveLength(5);
  });

  it('leaves files for the next link when its time runs out', async () => {
    const listed = Array.from({ length: 3 }, (_, i) => listing('bc', `https://bcweightlifting.ca/${i}.pdf`, `Meet ${i}`, '2026-04-12'));
    mockListFiles.mockImplementation(async (source) => (source === 'bc' ? listed : []));
    const springBytes = pdf('spring', springLines);
    let now = Date.parse('2026-12-19T06:55:00Z');
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    mockBytes.mockImplementation(async () => {
      now += 5 * 60 * 1000;
      return springBytes;
    });
    const { ctx } = actionCtx();
    const failure = describeFailure(await runJob(ctx).catch((error: unknown) => error));
    expect(failure.failures?.filter((f) => f.notReached).map((f) => f.error)).toEqual([NOT_REACHED, NOT_REACHED]);
  });
});

describe('wch-results cron jobs', () => {
  it('read British Columbia alone and every other source in a second job, each once', async () => {
    const asked: unknown[] = [];
    const ctx = { runAction: async (_ref: unknown, args: unknown) => asked.push(args) };
    for (const job of ['wch-results-bc', 'wch-results']) {
      const link = JOBS[job]?.run;
      if (link?.kind !== 'sources') throw new Error(`${job} is not a sources job`);
      await link.runLink(ctx as never, null);
    }
    const sources = asked.flatMap((args) => (args as { sources: string[] }).sources);
    expect(asked[0]).toEqual({ sources: ['bc'] });
    expect([...sources].sort()).toEqual([...WCH_SOURCES].sort());
  });

  it('continue with the files a run did not reach, from the same sources', async () => {
    const asked: unknown[] = [];
    const link = JOBS['wch-results-bc']?.run;
    if (link?.kind !== 'sources') throw new Error('wch-results-bc is not a sources job');
    await link.runLink({ runAction: async (_ref: unknown, args: unknown) => asked.push(args) } as never, [SPRING]);
    expect(asked).toEqual([{ sources: ['bc'], only: [SPRING] }]);
  });
});

describe('wch-results backfill', () => {
  it('works through one source a link, scheduling itself while files are left, and never reads a file twice in one pass', async () => {
    const listed = Array.from({ length: 2 }, (_, i) => listing('bc', `https://bcweightlifting.ca/${i}.pdf`, `Meet ${i}`, new Date().toISOString().slice(0, 10)));
    mockListFiles.mockImplementation(async (source) => (source === 'bc' ? listed : []));
    let now = Date.parse('2026-12-19T06:55:00Z');
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    mockBytes.mockImplementation(async (url) => {
      now += 5 * 60 * 1000;
      return pdf(url, springLines);
    });
    const { ctx, scheduled } = actionCtx();
    const step = handlerOf<Record<string, unknown>, void>(backfill);
    await step(ctx, { sources: ['bc', 'masters'] });
    expect(scheduled).toEqual([expect.objectContaining({ name: 'scrapers/wchResults:backfill', args: expect.objectContaining({ sources: ['bc', 'masters'], link: 2, stored: 1 }) })]);
    await step(ctx, scheduled[0]?.args as Record<string, unknown>);
    expect(mockBytes).toHaveBeenCalledTimes(2);
    expect(scheduled[1]?.args).toMatchObject({ sources: ['masters'], link: 3, stored: 2 });
    await step(ctx, scheduled[1]?.args as Record<string, unknown>);
    expect(mockListFiles.mock.calls.map(([source]) => source)).toEqual(['bc', 'bc', 'masters']);
    expect(scheduled).toHaveLength(2);
  });
});

describe('wch-results reset', () => {
  it('forgets every file and its results, and any WCH result no file lists, leaves other federations alone, and the next run stores them again', async () => {
    mockListFiles.mockImplementation(async (source) =>
      source === 'bc' ? [listing('bc', SPRING, '2026 Spring Open', '2026-04-12'), listing('bc', MASTERS, '2026 Canadian Masters Championships', '2026-06-01')] : [],
    );
    const springBytes = pdf('spring', springLines);
    const mastersBytes = pdf('masters', mastersLines);
    mockBytes.mockImplementation(async (url) => (url === SPRING ? springBytes : mastersBytes));
    const { ctx, rows, db } = actionCtx();
    await runJob(ctx);
    const springEvent = rows('lifting_results').find((row) => row.meet === '2026 Spring Open');
    const sharing = { eventId: springEvent?.eventId, meet: '2026 Spring Open', date: '2026-04-12', age: "Junior Women's 58kg", total: 100, adaptive: false };
    await db.insert('lifting_results', { ...sharing, name: 'Ann Lee', nameKey: 'ann lee', federation: 'USAW' });
    await db.insert('lifting_results', { ...sharing, name: 'Ivy Orphan', nameKey: 'ivy orphan', federation: 'WCH' });
    expect(rows('lifting_results')).toHaveLength(13);

    await handlerOf<Record<string, unknown>, void>(reset)(ctx, {});

    expect(rows('wch_result_files')).toEqual([]);
    expect(rows('lifting_results').map((row) => row.federation)).toEqual(['USAW']);
    await expect(runJob(ctx)).resolves.toEqual({ files: 2, stored: 2 });
    expect(rows('lifting_results')).toHaveLength(12);
  });
});
