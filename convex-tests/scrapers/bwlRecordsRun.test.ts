import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { masters, run } from '../../convex/scrapers/bwlRecords';
import { HttpStatusError } from '../../convex/scrapers/lib/http';
import { BWL_MASTERS_URL, MASTERS_GROUPS } from '../../convex/scrapers/parse/bwlMasters';
import { describeFailure } from '../../convex/lib/cronAlerts';
import { handlerOf } from '../support/fakeDb';

const mockPayload = jest.fn<Promise<unknown>, []>();
jest.mock('../../convex/scrapers/lib/http', () => ({
  ...jest.requireActual('../../convex/scrapers/lib/http'),
  fetchJson: jest.fn(async () => mockPayload()),
}));

const fixture: unknown = JSON.parse(readFileSync(join(__dirname, 'fixtures/bwl-records-20261219.json'), 'utf8'));
const withSectionRelabelled = (title: string) => {
  const [page] = fixture as [{ content: { rendered: string } }];
  const start = page.content.rendered.indexOf(`<span class="bwl-results__item-title">${title}</span>`);
  const renamed = `${page.content.rendered.slice(0, start)}<span class="bwl-results__item-title">Under 13 Men</span>${page.content.rendered.slice(start + `<span class="bwl-results__item-title">${title}</span>`.length)}`;
  return [{ content: { rendered: renamed } }];
};

type Result = { records: unknown[]; deleted: string[]; failedSections: string[]; pruneRefused?: string };

function mutations() {
  return jest.fn(async (_ref: unknown, args: Record<string, unknown>) => {
    if ('keep' in args) return { deleted: ['U13 Women 40kg'] };
    return (args.rows as unknown[]).map(() => ({ wasInsert: true, wasChanged: true }));
  });
}
const calls = (runMutation: ReturnType<typeof mutations>) =>
  runMutation.mock.calls.map(([, args]) => ('keep' in args ? `prune${args.dryRun ? ' (dry run)' : ''}` : 'upsert'));

beforeEach(() => jest.spyOn(console, 'log').mockImplementation(() => undefined));
afterEach(() => jest.restoreAllMocks());

describe('bwl-records run', () => {
  it('stores every class as recordType BWL and prunes the BWL classes the page no longer lists', async () => {
    mockPayload.mockResolvedValue(fixture);
    const runMutation = mutations();
    const result = await handlerOf<Record<string, never>, Result>(run)({ runMutation }, {});
    expect(calls(runMutation)).toEqual(['prune (dry run)', 'upsert', 'prune']);
    expect(result.records).toHaveLength(80);
    expect(result.deleted).toEqual(['U13 Women 40kg']);
    const prune = runMutation.mock.calls.find(([, args]) => 'keep' in args)?.[1];
    expect(prune).toMatchObject({ recordType: 'BWL', allowShrink: false });
    expect(prune?.keep).toHaveLength(80);
    expect(prune?.groups).toHaveLength(10);
    expect(prune?.groups).not.toContainEqual(expect.objectContaining({ageCategory: 'Masters 35'}));
    const upsert = runMutation.mock.calls.find(([, args]) => 'rows' in args)?.[1] as { rows: Record<string, unknown>[] };
    expect(upsert.rows[0]).toEqual({
      recordType: 'BWL',
      ageCategory: 'Senior',
      gender: 'Men',
      weightClass: '60kg',
      snatchRecord: 113,
      cjRecord: 139,
      totalRecord: 252,
      snatchBy: { name: 'Standard' },
      cjBy: { name: 'Standard' },
      totalBy: { name: 'Standard' },
    });
  });

  it('stores what it read, prunes nothing and fails naming a section it could not read', async () => {
    mockPayload.mockResolvedValue(withSectionRelabelled('Under 15 Men'));
    const runMutation = mutations();
    const failure = await handlerOf<Record<string, never>, Result>(run)({ runMutation }, {}).catch((error: unknown) => error);
    expect(describeFailure(failure).failedSources).toEqual(['U15 Men', 'section Under 13 Men']);
    expect(calls(runMutation)).toEqual(['upsert']);
  });

  it('previews without writing, and skips the prune preview when a section was not read', async () => {
    mockPayload.mockResolvedValue(fixture);
    const runMutation = mutations();
    const result = await handlerOf<{ dryRun: boolean }, Result>(run)({ runMutation }, { dryRun: true });
    expect(calls(runMutation)).toEqual(['prune (dry run)', 'prune (dry run)']);
    expect(result.deleted).toEqual(['U13 Women 40kg']);
    mockPayload.mockResolvedValue(withSectionRelabelled('Under 15 Men'));
    const partial = mutations();
    expect(await handlerOf<{ dryRun: boolean }, Result>(run)({ runMutation: partial }, { dryRun: true })).toMatchObject({ deleted: [], failedSections: ['section Under 13 Men', 'U15 Men'] });
    expect(partial).not.toHaveBeenCalled();
  });

  it('fails and writes nothing when the page has no weightlifting records', async () => {
    mockPayload.mockResolvedValue([{ content: { rendered: '<p>Moved</p>' } }]);
    const runMutation = mutations();
    await expect(handlerOf<Record<string, never>, Result>(run)({ runMutation }, {})).rejects.toThrow('expected one Weightlifting records section');
    mockPayload.mockResolvedValue([{ content: { rendered: '<div class="bwl-results__main"><h3 class="bwl-results__rowtitle">Weightlifting</h3></div>' } }]);
    const failure = await handlerOf<Record<string, never>, Result>(run)({ runMutation }, {}).catch((error: unknown) => error);
    expect(describeFailure(failure).error).toContain('bwl-records: nothing read from the British records page');
    expect(runMutation).not.toHaveBeenCalled();
  });
});

describe('bwl-masters-records run', () => {
  const items = ['Male', 'Female'].flatMap((sex) =>
    [['Snatch', 74], ['Clean & Jerk', 89], ['Total', 160]].map(([record_type, record_weight]) => ({
      sex,
      expand: { age_group: { age_group: sex === 'Male' ? 'M45' : 'W45' } },
      adaptive: 'No',
      record_type,
      record_weight,
      record_holder_name: 'A. Lifter',
      weight_group: sex === 'Male' ? '110+' : '86+',
      Venue: 'Telford',
    })),
  );
  const book = { page: 1, totalPages: 1, totalItems: items.length, items };
  const runMasters = (runMutation: ReturnType<typeof mutations>) => handlerOf<Record<string, never>, Result>(masters)({ runMutation }, {});

  beforeEach(() => mockPayload.mockReset());

  it('reads the book again after a passing failure, and prunes only the masters groups', async () => {
    mockPayload.mockRejectedValueOnce(new HttpStatusError(BWL_MASTERS_URL, 503)).mockResolvedValue(book);
    const runMutation = mutations();
    await expect(runMasters(runMutation)).resolves.toMatchObject({ failedSections: [] });
    expect(mockPayload).toHaveBeenCalledTimes(2);
    expect(calls(runMutation)).toEqual(['prune (dry run)', 'upsert', 'prune']);
    for (const [, args] of runMutation.mock.calls.filter(([, sent]) => 'keep' in sent)) expect(args).toMatchObject({ recordType: 'BWL', groups: MASTERS_GROUPS, allowShrink: false });
  });

  it('writes nothing when the book is refused or incomplete', async () => {
    const runMutation = mutations();
    mockPayload.mockRejectedValue(new HttpStatusError(BWL_MASTERS_URL, 404));
    await expect(runMasters(runMutation)).rejects.toThrow('failed after 1 attempt(s)');
    mockPayload.mockResolvedValue({ ...book, totalPages: 2 });
    await expect(runMasters(runMutation)).rejects.toThrow('incomplete British Masters record book');
    expect(runMutation).not.toHaveBeenCalled();
  });
});
