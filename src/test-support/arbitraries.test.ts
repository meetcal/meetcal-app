import * as fc from 'fast-check';

import { corruptedArb } from '@/test-support/arbitraries';

describe('shared arbitraries', () => {

  it('corrupts a copy, never the original', () => {
    const valid = { meet: 'Nationals', sessions: [{ id: 1, platform: 'Red' }] };
    const snapshot = structuredClone(valid);
    fc.assert(
      fc.property(corruptedArb(valid), () => {
        expect(valid).toEqual(snapshot);
      }),
    );
  });

  it('can reach every node of the payload', () => {
    const valid = { sessions: [{ id: 1 }] };
    const seen = fc.sample(corruptedArb(valid), { numRuns: 500, seed: 1 });
    expect(seen).toContainEqual({ sessions: [{}] });
    expect(seen).toContainEqual({ sessions: [] });
    expect(seen).toContainEqual({});
    expect(seen).toContainEqual([valid]);
  });
});
