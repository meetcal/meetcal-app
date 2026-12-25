import { ConvexError } from 'convex/values';
import { describeFailure } from '../../convex/lib/cronAlerts';
import { fetchPageText } from '../../convex/scrapers/lib/incompleteChain';
import { parseUsamwEvents } from '../../convex/scrapers/parse/usamwEvents';
import { run } from '../../convex/scrapers/usamwEvents';
import { handlerOf } from '../support/fakeDb';

jest.mock('../../convex/scrapers/lib/incompleteChain', () => ({ fetchPageText: jest.fn(async () => 'events page') }));
jest.mock('../../convex/scrapers/parse/usamwEvents', () => ({
  EVENTS_URL: 'https://usamasters.test/events',
  parseUsamwEvents: jest.fn(() => ({ events: [{ name: 'American Masters', timeZone: 'America/New_York' }], undated: [] })),
}));

const SYNCED = { inserted: ['American Masters'], updated: [], unchanged: [], ambiguous: [], renamed: [], ambiguousEvents: [], renamedEvents: [] };
const runWith = (runMutation: jest.Mock, dryRun?: boolean) => handlerOf<{ dryRun?: boolean }>(run)({ runMutation }, { dryRun });

describe('USA Masters events run', () => {
  it('stores the events it read, and stores nothing in a dry run', async () => {
    const runMutation = jest.fn(async () => SYNCED);
    await expect(runWith(runMutation, true)).resolves.toMatchObject({ events: [{ name: 'American Masters' }], inserted: [] });
    expect(runMutation).not.toHaveBeenCalled();
    await expect(runWith(runMutation)).resolves.toMatchObject({ events: [{ name: 'American Masters' }], inserted: ['American Masters'] });
  });

  it('fails naming an event that matches more than one meet', async () => {
    const failureFor = async (meets: string[]) => {
      const runMutation = jest.fn(async () => ({ ...SYNCED, ambiguousEvents: [{ event: 'American Masters', meets }] }));
      return describeFailure(await runWith(runMutation).catch((error: unknown) => error));
    };
    expect(await failureFor(['A', 'B'])).toMatchObject({ failedSources: ['event American Masters'], error: expect.stringContaining('matches more than one meet, not updated: American Masters: A / B') });
    expect((await failureFor(['A'])).error).toContain('may share its days with the meet of an event whose dates could not be read, not updated: American Masters: A');
  });

  it('stores the dated events, then fails naming one whose dates it could not read', async () => {
    const undated = [{ name: 'Spring Masters', year: 2027 }];
    (parseUsamwEvents as jest.Mock).mockReturnValueOnce({ events: [{ name: 'American Masters', timeZone: 'America/New_York' }], undated });
    const runMutation = jest.fn(async () => SYNCED);
    const failure = await runWith(runMutation).catch((error: unknown) => error);
    expect(runMutation).toHaveBeenCalledWith(expect.anything(), { events: [expect.objectContaining({ name: 'American Masters' })], undated });
    expect(describeFailure(failure).failedSources).toEqual(['event Spring Masters']);
  });

  it('rejects with the original error when the page, the parser or the write fails', async () => {
    const runMutation = jest.fn(async () => SYNCED);
    const dropped = new TypeError('fetch failed');
    (fetchPageText as jest.Mock).mockRejectedValueOnce(dropped);
    await expect(runWith(runMutation)).rejects.toBe(dropped);

    const unparsed = new RangeError('Invalid time value');
    (parseUsamwEvents as jest.Mock).mockImplementationOnce(() => {
      throw unparsed;
    });
    await expect(runWith(runMutation)).rejects.toBe(unparsed);

    (parseUsamwEvents as jest.Mock).mockReturnValueOnce({ events: [], undated: [{ name: 'Spring Masters' }] });
    await expect(runWith(runMutation)).rejects.toThrow('usamw events: parsed 0 events');
    expect(runMutation).not.toHaveBeenCalled();

    const refused = new ConvexError('too many meets');
    runMutation.mockRejectedValueOnce(refused);
    await expect(runWith(runMutation)).rejects.toBe(refused);
  });
});
