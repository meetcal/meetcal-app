import { getFunctionName } from 'convex/server';
import { describeFailure } from '../../convex/lib/cronAlerts';
import { run, retitledMeetMessage, unlistedMeetMessage } from '../../convex/scrapers/meets';
import { renamedMeetMessage } from '../../convex/scrapers/parse/meets';
import { handlerOf } from '../support/fakeDb';

type Row = { name: string };
type Outcome = { wasInsert: boolean; wasChanged: boolean; storedAs?: string; retitledFrom?: string };

const address = 'Gym, 1 Main St, Knoxville, Tennessee, United States of America, 37902';
const listed = (id: string, name: string, subtitle = '12/05/2026 - 12/06/2026') => ({ id, name, address, subtitle });

function widget(data: unknown[]) {
  jest.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ total: data.length, data }));
}

function deployment(outcomes: Record<string, Outcome> = {}, unlisted: { name: string; sourceId: string; startDate: string }[] = []) {
  const written: string[] = [];
  const ctx = {
    runQuery: async (_ref: unknown, { rows }: { rows: Row[] }) => ({ stored: rows.map(() => null), unlisted }),
    runMutation: async (ref: unknown, { rows }: { rows: Row[] }) => {
      expect(getFunctionName(ref as never)).toBe('ingest:upsertMeets');
      written.push(...rows.map(({ name }) => name));
      return rows.map(({ name }) => outcomes[name] ?? { wasInsert: false, wasChanged: false });
    },
  };
  const failureOf = async (dryRun = false) => {
    const error: unknown = await handlerOf<{ dryRun?: boolean }>(run)(ctx, { dryRun }).then(() => null, (failure: unknown) => failure);
    return error === null ? [] : (describeFailure(error).failures ?? []).map(({ source, error: reason }) => [source, reason]);
  };
  return { written, failureOf };
}

beforeEach(() => {
  jest.useFakeTimers({ now: Date.UTC(2026, 10, 11), advanceTimers: true });
  for (const method of ['error', 'log', 'warn'] as const) jest.spyOn(console, method).mockImplementation(() => {});
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('what the meet sync alerts about', () => {
  it('names the listing, and writes nothing, when the listing cannot be read', async () => {
    jest.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ data: [] }));
    const { written, failureOf } = deployment();
    expect(await failureOf()).toEqual([['widget', 'widget: no match count (total undefined)']]);
    expect(written).toEqual([]);
  });

  it('stores the meets it can read, and names the ones it cannot', async () => {
    widget([listed('1', 'Ohio WSO Championships'), listed('2', 'Utah WSO Championships', '12/5/26')]);
    const { written, failureOf } = deployment();
    expect(await failureOf()).toEqual([['widget', 'Utah WSO Championships: unreadable dates "12/5/26"']]);
    expect(written).toEqual(['Ohio WSO Championships']);
  });

  it('names a meet that is no longer listed, was renamed, or was retitled', async () => {
    widget([listed('1', 'Ohio WSO Championships'), listed('2', 'Utah WSO Championships')]);
    const { failureOf } = deployment(
      {
        'Ohio WSO Championships': { wasInsert: true, wasChanged: true, storedAs: 'Ohio WSO Championships (2)' },
        'Utah WSO Championships': { wasInsert: false, wasChanged: true, storedAs: 'Utah Open WSO', retitledFrom: 'Utah Open WSO' },
      },
      [{ name: 'Iowa WSO Championships', sourceId: '9', startDate: '2026-12-01' }],
    );
    const failures = await failureOf();
    expect(failures).toHaveLength(3);
    expect(failures).toEqual(
      expect.arrayContaining([
        ['meet Iowa WSO Championships', unlistedMeetMessage('9', '2026-12-01')],
        ['meet Ohio WSO Championships', renamedMeetMessage('Ohio WSO Championships', 'Ohio WSO Championships (2)')],
        ['meet Utah Open WSO', retitledMeetMessage('Utah Open WSO', 'Utah WSO Championships', 'Utah Open WSO')],
      ]),
    );
  });

  it('writes nothing and fails on no meet in a dry run', async () => {
    widget([listed('1', 'Ohio WSO Championships'), listed('2', 'Utah WSO Championships', '12/5/26')]);
    const { written, failureOf } = deployment();
    expect(await failureOf(true)).toEqual([]);
    expect(written).toEqual([]);
  });
});
