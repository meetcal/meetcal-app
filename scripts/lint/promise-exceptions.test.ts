import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import * as Effect from 'effect/Effect';

import { NO_PROMISE_CODE_RULE, PROMISE_EXCEPTIONS } from '../../lint-effects.cjs';
import { repositoryFiles } from '../check/repository-files';
import { lintProbes, type LintFinding } from './oxlint-probe';

const LINT_TIMEOUT_MS = 120_000;
const ROOT = resolve(__dirname, '..', '..');

const textOf = (file: string) => readFileSync(join(ROOT, file), 'utf8');

describe('the exceptions to the Promise rule', () => {
  let findings: LintFinding[] = [];
  const elsewhere = (file: string) => file.replace(/\.ts$/, 'Elsewhere.ts');
  const findingsIn = (path: string) => findings.filter(({ file, ruleId }) => file === path && ruleId === NO_PROMISE_CODE_RULE);

  beforeAll(async () => {
    const probes = PROMISE_EXCEPTIONS.flatMap(({ file }) => [
      { file, source: `${textOf(file)}\nexport async function planted() {}\n` },
      { file: elsewhere(file), source: textOf(file) },
    ]);
    findings = await Effect.runPromise(lintProbes(probes));
  }, LINT_TIMEOUT_MS);

  it.each(PROMISE_EXCEPTIONS.map(({ file, name }) => [name, file] as const))('covers %s in %s, which still needs it, and nothing else there', (_name, file) => {
    expect(findingsIn(elsewhere(file))).not.toEqual([]);
    expect(findingsIn(file)).toHaveLength(1);
  });

  it('are the only ones: no file turns an Effect rule off for itself', () => {
    const suppressing = repositoryFiles(ROOT, 'src').filter((file) => /\.tsx?$/.test(file) && /(?:oxlint|eslint)-disable[^\n]*meetcal-effects\//.test(textOf(file)));
    expect(suppressing).toEqual([]);
  });
});
