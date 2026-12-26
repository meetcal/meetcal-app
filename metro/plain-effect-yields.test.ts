import { execFileSync } from 'node:child_process';
import path from 'node:path';

import { loadPartialConfig, transformSync } from '@babel/core';
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';

const { version } = require('./plain-effect-yields');

const ROOT = path.join(__dirname, '..');

const compiled = (source: string, file = 'src/lib/example.ts') =>
  transformSync(source, { filename: path.join(ROOT, file), cwd: ROOT, caller: { name: 'metro' } })?.code ?? '';

class Refused extends Data.TaggedError('Refused')<{ message: string }> {}

const BODY = `
  const first = yield* Effect.succeed(asked);
  if (first < 0) return yield* new Refused({ message: 'negative' });
  const later = [];
  for (const step of [2, 3]) {
    const product = yield* Effect.promise(async () => first * step);
    later.push(() => product);
  }
  return [first, ...later.map((read) => read())];
`;

const FORMS: [string, string][] = [
  ['Effect.fnUntraced', `Effect.fnUntraced(function* (asked) {${BODY}})`],
  ['Effect.gen', `(asked) => Effect.gen(function* () {${BODY}})`],
];

function evaluated(form: string, file?: string): (asked: number) => Effect.Effect<number[], Refused> {
  const code = compiled(`globalThis.example = ${form};`, file);
  const scope: { example?: (asked: number) => Effect.Effect<number[], Refused> } = {};
  new Function('globalThis', 'Effect', 'Refused', 'require', code)(scope, Effect, Refused, require);
  if (!scope.example) throw new Error('The compiled example set nothing');
  return scope.example;
}

describe('plain Effect yields', () => {
  it.each(FORMS)('gives an %s body the values and failures the delegating form gives', async (_name, form) => {
    expect(compiled(form)).not.toMatch(/yield\s*\*\s*(?:Effect|new)\b/);
    expect(compiled(form, 'convex/example.ts')).toMatch(/yield\s*\*\s*Effect\b/);
    for (const run of [evaluated(form, 'convex/example.ts'), evaluated(form)]) {
      await expect(Effect.runPromise(run(2))).resolves.toEqual([2, 4, 6]);
      expect(Result.getFailure(await Effect.runPromise(Effect.result(run(-1))))).toMatchObject({ value: { message: 'negative' } });
    }
  });

  it('keeps delegation in a generator that no Effect runs', () => {
    expect(compiled('export function* all() { yield* [1, 2]; }')).toMatch(/yield\s*\*\s*\[1,\s*2\]/);
    expect(compiled('Effect.gen(function* () { return Array.from((function* () { yield* [1]; })()); })')).toMatch(/yield\s*\*\s*\[1\]/);
  });

  it("puts the contents of the step in Jest's and Metro's cache keys", () => {
    const plugins = loadPartialConfig({ filename: path.join(ROOT, 'src/lib/example.ts'), cwd: ROOT, caller: { name: 'metro' } })?.options.plugins;
    expect(plugins).toContainEqual(expect.objectContaining({ options: { version } }));
    expect(execFileSync('node', ['-p', "require('./metro.config').cacheVersion"], { cwd: ROOT, encoding: 'utf8' })).toContain(version);
  });
});
