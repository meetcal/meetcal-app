import * as fc from 'fast-check';

const { fastCheckParameters, GATE_SEED, GATE_RUNS } = jest.requireActual('./fast-check-config.js') as {
  fastCheckParameters: (env: Record<string, string | undefined>) => Record<string, unknown>;
  GATE_SEED: number;
  GATE_RUNS: number;
};

describe('fastCheckParameters', () => {
  it('runs the gate on one fixed seed and case count, so a rerun checks the same cases', () => {
    expect(fastCheckParameters({})).toEqual({ numRuns: GATE_RUNS, seed: GATE_SEED });
    expect(fc.readConfigureGlobal()).toEqual(fastCheckParameters(process.env));
  });

  it('explores a fresh seed only when asked for a random one', () => {
    expect(fastCheckParameters({ FC_SEED: 'random', FC_NUM_RUNS: '2000' })).toEqual({ numRuns: 2000 });
  });

  it('reads the case count, seed and shrink path', () => {
    expect(fastCheckParameters({ FC_NUM_RUNS: '5000', FC_SEED: '-42', FC_PATH: '3:1:0' })).toEqual({
      numRuns: 5000,
      seed: -42,
      path: '3:1:0',
    });
  });

  it('rejects values that would silently run nothing', () => {
    expect(() => fastCheckParameters({ FC_NUM_RUNS: '0' })).toThrow(/FC_NUM_RUNS/);
    expect(() => fastCheckParameters({ FC_NUM_RUNS: 'lots' })).toThrow(/FC_NUM_RUNS/);
    expect(() => fastCheckParameters({ FC_SEED: '1.5' })).toThrow(/FC_SEED/);
    expect(() => fastCheckParameters({ FC_PATH: '0' })).toThrow(/FC_SEED/);
    expect(() => fastCheckParameters({ FC_SEED: 'random', FC_PATH: '0' })).toThrow(/FC_SEED/);
  });
});
