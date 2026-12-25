import { federationEventCounts } from '../convex/migrations';
import { fakeMutationCtx, handlerOf } from './support/fakeDb';

const result = (federation: string, eventId: string, legacyId?: string) => ({ federation, eventId, meet: `Meet ${eventId}`, date: '2026-05-02', name: 'Ann Lee', ...(legacyId ? { legacyId } : {}) });

it("counts each event's rows and legacy rows of one federation", async () => {
  const store = fakeMutationCtx({ lifting_results: [result('BWL', 'bwl-1049', '7'), result('BWL', 'bwl-1049'), result('BWL', ''), result('USAW', '1049')] });
  expect(await handlerOf(federationEventCounts)(store.ctx, { federation: 'BWL' })).toMatchObject({
    isDone: true,
    events: { 'bwl-1049': { meet: 'Meet bwl-1049', rows: 2, legacy: 1 }, '': { meet: 'Meet ', rows: 1, legacy: 0 } },
  });
});
