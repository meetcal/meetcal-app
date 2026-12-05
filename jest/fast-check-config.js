'use strict';

const GATE_SEED = 20_261_204;
const GATE_RUNS = 100;
const RANDOM_SEED = 'random';

function positiveInteger(name, raw) {
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer, got ${JSON.stringify(raw)}`);
  }
  return value;
}

function seedFrom(raw) {
  if (raw === undefined || raw === '') return GATE_SEED;
  if (raw === RANDOM_SEED) return undefined;
  const seed = Number(raw);
  if (!Number.isSafeInteger(seed)) {
    throw new Error(`FC_SEED must be an integer or "${RANDOM_SEED}", got ${JSON.stringify(raw)}`);
  }
  return seed;
}

function fastCheckParameters(env) {
  const parameters = { numRuns: env.FC_NUM_RUNS ? positiveInteger('FC_NUM_RUNS', env.FC_NUM_RUNS) : GATE_RUNS };
  const seed = seedFrom(env.FC_SEED);
  if (seed !== undefined) parameters.seed = seed;
  if (env.FC_PATH) {
    if (seed === undefined || !env.FC_SEED) throw new Error('FC_PATH replays a failure only together with its FC_SEED');
    parameters.path = env.FC_PATH;
  }
  return parameters;
}

module.exports = { fastCheckParameters, GATE_SEED, GATE_RUNS, RANDOM_SEED };
