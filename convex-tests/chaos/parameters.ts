import { fastCheckParameters } from '../../jest/fast-check-config.js';

const CHAOS_GATE_RUNS = 30;

export const chaosParameters = (env: Record<string, string | undefined>) => {
  const parameters = fastCheckParameters(env);
  return env.FC_NUM_RUNS ? parameters : { ...parameters, numRuns: CHAOS_GATE_RUNS };
};
