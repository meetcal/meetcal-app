import { fakeMutationCtx, handlerOf } from './support/fakeDb';
import { pruneStandards, upsertStandards } from '../convex/ingest';

type Row = Record<string, unknown>;
type Key = { ageCategory: string; gender: string; weightClass: string };

const upsert = handlerOf<{ rows: Row[] }, { wasInsert: boolean; wasChanged: boolean }[]>(upsertStandards);
const prune = handlerOf<{ federation?: string; keep: Key[]; allowShrink?: boolean; dryRun?: boolean }, { deleted: string[] }>(pruneStandards);

const usaw = (weightClass: string, extra: Row = {}): Row => ({ ageCategory: 'Senior', gender: 'Men', weightClass, standardA: 300, standardB: 280, ...extra });
const bwl = (weightClass: string, extra: Row = {}): Row => ({ federation: 'BWL', ageCategory: 'Senior', gender: 'Men', weightClass, standardA: 320, standardB: 310, ...extra });
const key = ({ ageCategory, gender, weightClass }: Row) => ({ ageCategory, gender, weightClass }) as Key;
const names = (rows: Row[]) => rows.map((r) => `${r.federation ?? '-'} ${r.ageCategory} ${r.gender} ${r.weightClass}`);

beforeEach(() => jest.spyOn(console, 'log').mockImplementation(() => undefined));
afterEach(() => jest.restoreAllMocks());

describe('standards of each federation are their own set', () => {
  it('stores a BWL standard beside the USAW one for the same class, and a USAW one without a federation', async () => {
    const { ctx, rows } = fakeMutationCtx({ standards: [usaw('60kg')] });
    expect(await upsert(ctx, { rows: [bwl('60kg'), usaw('60kg', { federation: 'usaw', standardA: 301 })] })).toEqual([
      { wasInsert: true, wasChanged: true },
      { wasInsert: false, wasChanged: true },
    ]);
    expect(rows('standards')).toEqual([usaw('60kg', { standardA: 301 }), bwl('60kg')]);
    expect(await upsert(ctx, { rows: [bwl('60kg'), usaw('60kg', { standardA: 301 })] })).toEqual([
      { wasInsert: false, wasChanged: false },
      { wasInsert: false, wasChanged: false },
    ]);
  });

  it('stores a standard with no B standard, and clears a B standard the source dropped', async () => {
    const { ctx, rows } = fakeMutationCtx({ standards: [bwl('60kg', { ageCategory: 'U23' })] });
    const withoutB = { federation: 'BWL', ageCategory: 'U23', gender: 'Men', weightClass: '60kg', standardA: 240 };
    expect(await upsert(ctx, { rows: [withoutB] })).toEqual([{ wasInsert: false, wasChanged: true }]);
    expect(rows('standards')).toEqual([withoutB]);
    expect(await upsert(ctx, { rows: [withoutB] })).toEqual([{ wasInsert: false, wasChanged: false }]);
  });

  it('reads a USAW standard stored with its federation spelled out as the same USAW row', async () => {
    const { ctx, rows } = fakeMutationCtx({ standards: [usaw('60kg', { federation: 'USAW' })] });
    expect(await upsert(ctx, { rows: [usaw('60kg')] })).toEqual([{ wasInsert: false, wasChanged: true }]);
    expect(rows('standards')).toEqual([usaw('60kg')]);
  });

  it('prunes only the federation asked, USAW meaning the rows with no federation or USAW', async () => {
    const stored = [usaw('60kg'), usaw('61kg', { federation: 'USAW' }), usaw('71kg'), bwl('60kg'), bwl('55kg')];
    const usawRun = fakeMutationCtx({ standards: stored });
    expect(await prune(usawRun.ctx, { federation: 'USAW', keep: [key(usaw('60kg')), key(usaw('61kg'))] })).toEqual({ deleted: ['Senior Men 71kg'] });
    expect(names(usawRun.rows('standards'))).toEqual(['- Senior Men 60kg', 'USAW Senior Men 61kg', 'BWL Senior Men 60kg', 'BWL Senior Men 55kg']);

    const bwlRun = fakeMutationCtx({ standards: stored });
    expect(await prune(bwlRun.ctx, { federation: 'BWL', keep: [key(bwl('60kg'))] })).toEqual({ deleted: ['Senior Men 55kg'] });
    expect(names(bwlRun.rows('standards'))).toEqual(['- Senior Men 60kg', 'USAW Senior Men 61kg', '- Senior Men 71kg', 'BWL Senior Men 60kg']);
  });

  it('prunes USAW standards when no federation is named, as the job did before BWL standards were stored', async () => {
    const { ctx, rows } = fakeMutationCtx({ standards: [usaw('60kg'), usaw('71kg'), bwl('55kg')] });
    expect(await prune(ctx, { keep: [key(usaw('60kg'))] })).toEqual({ deleted: ['Senior Men 71kg'] });
    expect(names(rows('standards'))).toEqual(['- Senior Men 60kg', 'BWL Senior Men 55kg']);
  });

  it("does not count another federation's classes toward the shrink limit or an emptied age group", async () => {
    const usawClasses = Array.from({ length: 30 }, (_, i) => usaw(`${50 + i}kg`, { ageCategory: 'Junior' }));
    const { ctx, rows } = fakeMutationCtx({ standards: [...usawClasses, bwl('60kg')] });
    expect(await prune(ctx, { federation: 'BWL', keep: [key(bwl('60kg'))] })).toEqual({ deleted: [] });
    await expect(prune(ctx, { federation: 'BWL', keep: [key(bwl('65kg', { ageCategory: 'U23' }))] })).rejects.toThrow('refusing to delete every stored BWL standards class of Senior Men');
    expect(rows('standards')).toHaveLength(31);
  });
});
