import type { ActionCtx } from '../../convex/_generated/server';
import { describeFailure } from '../../convex/lib/cronAlerts';
import * as federationStandards from '../../convex/scrapers/lib/federationStandards';
import * as recordSync from '../../convex/scrapers/lib/recordSync';
import { syncSummary } from '../../convex/scrapers/lib/recordRows';
import { runScraper } from '../../convex/scrapers/lib/sourceError';
import { recordClass } from '../../convex/scrapers/parse/recordClass';

const syncRecordType = (...args: Parameters<typeof recordSync.syncRecordType>) => runScraper(recordSync.syncRecordType(...args));
const storeFederationStandards = (...args: Parameters<typeof federationStandards.storeFederationStandards>) => runScraper(federationStandards.storeFederationStandards(...args));

const seniorMen = { ageCategory: 'Senior', gender: 'Men' };
const records = [recordClass({ ...seniorMen, weightClass: '60kg' }, { snatch: { value: 120 }, cj: { value: 150 }, total: { value: 270 } })];
const unread = [{ source: 'U15 Women', error: 'not on the page' }];
const base = { job: 'test-records', recordType: 'TEST', source: 'the page', records, failures: [], dryRun: false, allowShrink: undefined };

const stepOf = (args: Record<string, unknown>) => ('rows' in args ? 'upsert' : args.dryRun ? 'preview' : 'prune');

function mutations({ refuse = false, failing }: { refuse?: boolean; failing?: { step: string; error: Error } } = {}) {
  return jest.fn(async (_ref: unknown, args: Record<string, unknown>) => {
    if (failing && stepOf(args) === failing.step) throw failing.error;
    if ('rows' in args) return [{ wasInsert: true, wasChanged: true }];
    if (refuse && !args.allowShrink) throw new Error('refusing to delete');
    return { deleted: ['Senior Men 56kg'] };
  });
}
const actionCtx = (runMutation: ReturnType<typeof mutations>) => ({ runMutation: runMutation as unknown as ActionCtx['runMutation'] });
const steps = (runMutation: ReturnType<typeof mutations>) => runMutation.mock.calls.map(([, args]) => stepOf(args));
const caught = (run: Promise<unknown>) => run.then(() => { throw new Error('the sync did not fail'); }, (error: unknown) => describeFailure(error));

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('the record sync every federation runs (#754)', () => {
  it('previews the prune, stores the classes, then prunes', async () => {
    const runMutation = mutations();
    await expect(syncRecordType(actionCtx(runMutation), base)).resolves.toMatchObject({ inserted: 1, deleted: ['Senior Men 56kg'], failedSections: [] });
    expect(steps(runMutation)).toEqual(['preview', 'upsert', 'prune']);
  });

  it('keeps stale classes when a section was not read, unless the read groups are pruned on their own', async () => {
    const keeping = mutations();
    expect(await caught(syncRecordType(actionCtx(keeping), { ...base, failures: unread }))).toMatchObject({ error: expect.stringContaining('stale classes not pruned'), failedSources: ['U15 Women'] });
    expect(steps(keeping)).toEqual(['upsert']);

    const pruning = mutations();
    expect(await caught(syncRecordType(actionCtx(pruning), { ...base, failures: unread, groups: [seniorMen], onFailure: 'pruneReadGroups' }))).toMatchObject({ error: expect.stringContaining('the rest was stored'), failedSources: ['U15 Women'] });
    expect(steps(pruning)).toEqual(['preview', 'upsert', 'prune']);
    expect(pruning.mock.calls.at(-1)?.[1]).toMatchObject({ groups: [seniorMen] });
  });

  it('names the unread sections beside a refused prune, and stores nothing', async () => {
    const runMutation = mutations({ refuse: true });
    expect(await caught(syncRecordType(actionCtx(runMutation), { ...base, failures: unread, onFailure: 'pruneReadGroups' }))).toMatchObject({ failedSources: ['U15 Women', 'sync'] });
    expect(steps(runMutation)).toEqual(['preview']);
  });

  it('names the sync as what failed when every section was read and the prune refuses, so the alert says why', async () => {
    const runMutation = mutations({ refuse: true });
    expect(await caught(syncRecordType(actionCtx(runMutation), base))).toMatchObject({ error: expect.stringContaining('refusing to delete'), failedSources: ['sync'] });
    expect(steps(runMutation)).toEqual(['preview']);
  });

  it.each([
    { step: 'upsert', ran: ['preview', 'upsert'] },
    { step: 'prune', ran: ['preview', 'upsert', 'prune'] },
  ])('names the sync beside the unread sections when the $step fails', async ({ step, ran }) => {
    const runMutation = mutations({ failing: { step, error: new Error('too many writes') } });
    expect(await caught(syncRecordType(actionCtx(runMutation), { ...base, failures: unread, onFailure: 'pruneReadGroups' }))).toMatchObject({
      error: expect.stringMatching(/nothing stored.*too many writes/s),
      failedSources: ['U15 Women', 'sync'],
    });
    expect(steps(runMutation)).toEqual(ran);
  });

  it('names the sync when the classes cannot be stored and the stale ones are kept', async () => {
    const runMutation = mutations({ failing: { step: 'upsert', error: new Error('too many writes') } });
    expect(await caught(syncRecordType(actionCtx(runMutation), { ...base, failures: unread }))).toMatchObject({ failedSources: ['U15 Women', 'sync'] });
    expect(steps(runMutation)).toEqual(['upsert']);
  });

  it('rejects a dry run whose list of stale classes cannot be read, with the original error', async () => {
    const lost = new Error('connection lost');
    await expect(syncRecordType(actionCtx(mutations({ failing: { step: 'preview', error: lost } })), { ...base, dryRun: true })).rejects.toBe(lost);
  });

  it('lets a store shrink only when the caller allows it', async () => {
    const guarded = mutations();
    await syncRecordType(actionCtx(guarded), base);
    expect(guarded.mock.calls.map(([, args]) => args.allowShrink)).toEqual([false, false, false]);
    const allowed = mutations();
    await syncRecordType(actionCtx(allowed), { ...base, allowShrink: true });
    expect(allowed.mock.calls.map(([, args]) => args.allowShrink)).toEqual([true, true, true]);
  });

  it('logs no deletions when it keeps the stale classes', async () => {
    const logged = jest.spyOn(console, 'log').mockImplementation(() => {});
    await caught(syncRecordType(actionCtx(mutations()), { ...base, failures: unread }));
    expect(logged).toHaveBeenCalledWith(syncSummary('test-records', '1 parsed', { inserted: 1, updated: 0, unchanged: 0, deleted: [] }));
  });

  it('reports a dry run without failing, and writes nothing', async () => {
    const runMutation = mutations({ refuse: true });
    const logged = jest.spyOn(console, 'error').mockImplementation(() => {});
    await expect(syncRecordType(actionCtx(runMutation), { ...base, failures: unread, dryRun: true })).resolves.toMatchObject({ inserted: 0, deleted: [], failedSections: ['U15 Women'] });
    expect(logged).toHaveBeenCalledWith('test-records: U15 Women: not on the page');
    expect(steps(runMutation)).toEqual([]);
    await expect(syncRecordType(actionCtx(runMutation), { ...base, dryRun: true })).resolves.toMatchObject({ deleted: ['Senior Men 56kg'], pruneRefused: expect.stringContaining('refusing') });
    expect(steps(runMutation)).toEqual(['preview', 'preview']);
  });

  it('fails when nothing was read, naming the sections when it knows them', async () => {
    const runMutation = mutations();
    await expect(syncRecordType(actionCtx(runMutation), { ...base, records: [] })).rejects.toThrow('nothing parsed from the page');
    expect(await caught(syncRecordType(actionCtx(runMutation), { ...base, records: [], failures: unread }))).toMatchObject({ failedSources: ['U15 Women'] });
    expect(steps(runMutation)).toEqual([]);
  });
});

describe('the standards sync every federation runs (#754)', () => {
  const standards = [
    { ...seniorMen, weightClass: '60kg', standardA: 250, standardB: 240, validFrom: '2026-01-01' },
    { ...seniorMen, weightClass: '65kg', standardA: 260 },
  ];
  const sync = { job: 'test-standards', federation: 'TEST', read: 'standards', standards, allowShrink: undefined };

  it('sends only the stored fields, and leaves out a B standard the source does not set', async () => {
    const runMutation = mutations();
    await storeFederationStandards(actionCtx(runMutation), { ...sync, dryRun: false });
    expect(steps(runMutation)).toEqual(['preview', 'upsert', 'prune']);
    expect(runMutation.mock.calls[1]?.[1]).toStrictEqual({
      rows: [
        { federation: 'TEST', ...seniorMen, weightClass: '60kg', standardA: 250, standardB: 240 },
        { federation: 'TEST', ...seniorMen, weightClass: '65kg', standardA: 260 },
      ],
    });
  });

  it('writes nothing on a dry run', async () => {
    const runMutation = mutations({ refuse: true });
    await expect(storeFederationStandards(actionCtx(runMutation), { ...sync, dryRun: true })).resolves.toMatchObject({ inserted: 0, deleted: ['Senior Men 56kg'], pruneRefused: expect.stringContaining('refusing') });
    expect(steps(runMutation)).toEqual(['preview', 'preview']);
  });

  it.each([
    { step: 'preview', ran: ['preview'] },
    { step: 'upsert', ran: ['preview', 'upsert'] },
    { step: 'prune', ran: ['preview', 'upsert', 'prune'] },
  ])('rejects with the original error when the $step fails, and does nothing after it', async ({ step, ran }) => {
    const refused = new Error('refusing to delete');
    const runMutation = mutations({ failing: { step, error: refused } });
    await expect(storeFederationStandards(actionCtx(runMutation), { ...sync, dryRun: false })).rejects.toBe(refused);
    expect(steps(runMutation)).toEqual(ran);
  });
});
