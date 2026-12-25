import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { run } from '../../convex/scrapers/wchRecords';
import { WCH_RECORDS_MEDIA_API, WCH_RECORDS_PAGE } from '../../convex/scrapers/parse/wchRecords';
import { WCHM_RECORDS_PAGE } from '../../convex/scrapers/parse/wchMastersRecords';
import { describeFailure } from '../../convex/lib/cronAlerts';
import { answerPremiumReadsWithoutAPass, fakeMutationCtx, handlerOf } from '../support/fakeDb';
import { recordCategories, records } from '../../convex/reference';

answerPremiumReadsWithoutAPass();

const WORKBOOK_URL = 'https://weightliftingcanada.ca/wp-content/uploads/2026/01/WCH-Records.xlsx';
const workbook = new Uint8Array(readFileSync(join(__dirname, 'fixtures/wch-records-20261219.xlsx')));
const mastersPage = readFileSync(join(__dirname, 'fixtures/wchm-records-20261219.html'), 'utf8');
const recordsPage = `<a class="button" href="${WORKBOOK_URL}"><span>RECORDS</span><span></span></a>`;

const mockPages = new Map<string, string>();
const mockFiles = new Map<string, Uint8Array>();
const mockApis = new Map<string, unknown>();
const mockAnswer = <T>(found: Map<string, T>, url: string): T => {
  const value = found.get(url);
  if (value === undefined) throw new Error(`GET ${url} failed with 404`);
  return value;
};

jest.mock('../../convex/scrapers/lib/http', () => ({
  ...jest.requireActual('../../convex/scrapers/lib/http'),
  fetchText: jest.fn(async (url: string) => mockAnswer(mockPages, url)),
  fetchBytes: jest.fn(async (url: string) => mockAnswer(mockFiles, url)),
  fetchJson: jest.fn(async (url: string) => mockAnswer(mockApis, url)),
}));

type Result = { records: unknown[]; deleted: string[]; failedSections: string[]; pruneRefused?: string };

function mutations() {
  return jest.fn(async (_ref: unknown, args: Record<string, unknown>) => {
    if ('keep' in args) return { deleted: ['Youth Men 60kg'] };
    return (args.rows as unknown[]).map(() => ({ wasInsert: true, wasChanged: true }));
  });
}
const calls = (runMutation: ReturnType<typeof mutations>) =>
  runMutation.mock.calls.map(([, args]) => ('keep' in args ? `prune${args.dryRun ? ' (dry run)' : ''}` : 'upsert'));

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  mockPages.clear();
  mockFiles.clear();
  mockApis.clear();
  mockPages.set(WCH_RECORDS_PAGE, recordsPage);
  mockPages.set(WCHM_RECORDS_PAGE, mastersPage);
  mockFiles.set(WORKBOOK_URL, workbook);
});
afterEach(() => jest.restoreAllMocks());

describe('wch-records run', () => {
  it('stores the national and masters classes as recordType WCH and prunes the WCH classes neither lists', async () => {
    const runMutation = mutations();
    const result = await handlerOf<Record<string, never>, Result>(run)({ runMutation }, {});
    expect(calls(runMutation)).toEqual(['prune (dry run)', 'upsert', 'prune']);
    expect(result.records).toHaveLength(232);
    expect(result.deleted).toEqual(['Youth Men 60kg']);
    const prune = runMutation.mock.calls.find(([, args]) => 'keep' in args)?.[1];
    expect(prune).toMatchObject({ recordType: 'WCH', allowShrink: false });
    expect(prune?.keep).toHaveLength(232);
    const upsert = runMutation.mock.calls.find(([, args]) => 'rows' in args)?.[1] as { rows: Record<string, unknown>[] };
    expect(upsert.rows[0]).toEqual({
      recordType: 'WCH',
      ageCategory: 'Junior',
      gender: 'Women',
      weightClass: '48kg',
      snatchRecord: 77,
      cjRecord: 98,
      totalRecord: 175,
      snatchBy: { name: 'Rébéka Groulx', date: '2025-10-03' },
      cjBy: { name: 'Rébéka Groulx', date: '2025-10-03' },
      totalBy: { name: 'Rébéka Groulx', date: '2025-10-03' },
    });
    expect(upsert.rows.find((row) => row.ageCategory === 'Masters 30' && row.weightClass === '65kg')).toMatchObject({
      recordType: 'WCH',
      snatchRecord: 80,
      snatchBy: { name: 'Standard' },
    });
  });

  it('finds the workbook through the media API when the page has no RECORDS link', async () => {
    mockPages.set(WCH_RECORDS_PAGE, '<p>Records and Rankings</p>');
    mockApis.set(WCH_RECORDS_MEDIA_API, [{ date: '2026-01-24T15:55:38', source_url: WORKBOOK_URL }]);
    const result = await handlerOf<Record<string, never>, Result>(run)({ runMutation: mutations() }, {});
    expect(result.records).toHaveLength(232);
  });

  it('stores the source it read, prunes nothing and fails naming the source it could not read', async () => {
    mockPages.delete(WCHM_RECORDS_PAGE);
    const runMutation = mutations();
    const failure = await handlerOf<Record<string, never>, Result>(run)({ runMutation }, {}).catch((error: unknown) => error);
    expect(describeFailure(failure).failedSources).toEqual(['masters records']);
    expect(calls(runMutation)).toEqual(['upsert']);
    const upsert = runMutation.mock.calls[0]?.[1] as { rows: unknown[] };
    expect(upsert.rows).toHaveLength(32);
  });

  it.each([
    { what: 'the workbook is damaged', source: 'national records', stored: 200, reason: 'not an xlsx file', damage: () => mockFiles.set(WORKBOOK_URL, new Uint8Array(64)) },
    { what: 'the page links two workbooks', source: 'national records', stored: 200, reason: 'different RECORDS workbooks', damage: () => mockPages.set(WCH_RECORDS_PAGE, `${recordsPage}<a href="/other.xlsx">RECORDS</a>`) },
    { what: 'the media API answers no list', source: 'national records', stored: 200, reason: 'not a list', damage: () => { mockPages.set(WCH_RECORDS_PAGE, ''); mockApis.set(WCH_RECORDS_MEDIA_API, {}); } },
    { what: 'the masters page has no table', source: 'masters records', stored: 32, reason: 'expected one masters records table', damage: () => mockPages.set(WCHM_RECORDS_PAGE, '<p>Moved</p>') },
  ])('names only $source and stores the other source when $what', async ({ source, stored, reason, damage }) => {
    damage();
    const runMutation = mutations();
    const failure = await handlerOf<Record<string, never>, Result>(run)({ runMutation }, {}).catch((error: unknown) => error);
    expect(describeFailure(failure)).toMatchObject({ failedSources: [source], error: expect.stringContaining(reason) });
    expect(calls(runMutation)).toEqual(['upsert']);
    expect(runMutation.mock.calls[0]?.[1].rows).toHaveLength(stored);
  });

  it('previews without writing, and skips the prune preview when a source was not read', async () => {
    const runMutation = mutations();
    const result = await handlerOf<{ dryRun: boolean }, Result>(run)({ runMutation }, { dryRun: true });
    expect(calls(runMutation)).toEqual(['prune (dry run)', 'prune (dry run)']);
    expect(result.deleted).toEqual(['Youth Men 60kg']);
    mockFiles.delete(WORKBOOK_URL);
    const partial = mutations();
    expect(await handlerOf<{ dryRun: boolean }, Result>(run)({ runMutation: partial }, { dryRun: true })).toMatchObject({
      deleted: [],
      failedSections: ['national records'],
    });
    expect(partial).not.toHaveBeenCalled();
  });

  it('fails and writes nothing when neither source can be read', async () => {
    mockPages.clear();
    const runMutation = mutations();
    const failure = await handlerOf<Record<string, never>, Result>(run)({ runMutation }, {}).catch((error: unknown) => error);
    expect(describeFailure(failure).error).toContain('wch-records: nothing read from the Canadian records');
    expect(describeFailure(failure).failedSources).toEqual(['masters records', 'national records']);
    expect(runMutation).not.toHaveBeenCalled();
  });
});

describe('stored Canadian records', () => {
  const store = fakeMutationCtx({
    records: [
      { recordType: 'USAW', ageCategory: 'Senior', gender: 'Men', weightClass: '94kg', snatchRecord: 170, cjRecord: 210, totalRecord: 380 },
      { recordType: 'WCH', ageCategory: 'Senior', gender: 'Men', weightClass: '94kg', snatchRecord: 181, cjRecord: 210, totalRecord: 389 },
      { recordType: 'WCH', ageCategory: 'Masters 35', gender: 'Men', weightClass: '94kg', snatchRecord: 127, cjRecord: 162, totalRecord: 289 },
    ],
  });
  const typesOf = async (query: typeof records | typeof recordCategories, args: Record<string, unknown>) =>
    (JSON.parse((await handlerOf<Record<string, unknown>, { json: string }>(query)(store.ctx, args)).json) as { record_type: string; age_category: string }[]).map(
      (row) => `${row.record_type} ${row.age_category}`,
    );

  it('are left out unless a caller asks for WCH', async () => {
    expect(await typesOf(records, {})).toEqual(['USAW Senior']);
    expect(await typesOf(records, { includeFederations: ['WCH'] })).toEqual(['USAW Senior', 'WCH Senior', 'WCH Masters 35']);
    expect(await typesOf(records, { federation: 'WCH' })).toEqual(['WCH Senior', 'WCH Masters 35']);
    expect(await typesOf(recordCategories, {})).toEqual(['USAW Senior']);
    expect(await typesOf(recordCategories, { includeFederations: ['WCH'] })).toEqual(['USAW Senior', 'WCH Masters 35', 'WCH Senior']);
  });
});
