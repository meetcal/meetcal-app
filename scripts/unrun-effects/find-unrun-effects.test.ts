import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { unrunEffects } from './find-unrun-effects';

const REPOSITORY_ROOT = join(__dirname, '..', '..');
const TYPE_CHECK_TIMEOUT_MS = 60_000;

const DECLARATIONS = `import * as Effect from 'effect/Effect';
declare const saved: Effect.Effect<void>;
declare const save: (id: string) => Effect.Effect<void>;
declare const onPress: (handler: () => void) => void;
declare const onSettle: (handlers: { done?: () => void }) => void;
declare const maybe: boolean;
`;

const FORGOTTEN: Record<string, string> = {
  'a call': "export const run = () => { save('a'); };",
  'a value': 'export const run = () => { saved; };',
  'a call behind a condition': "export const run = () => { maybe && save('a'); };",
  'one marked void': "export const run = () => { void save('a'); };",
  'one awaited as if it were a Promise': "export const run = async () => { await save('a'); };",
  'one left out of a generator': "export const run = Effect.gen(function* () { save('a'); yield* saved; });",
  'one that another Effect gives back': "export const run = Effect.gen(function* () { yield* Effect.sync(() => save('a')); });",
  'a handler that gives it back': "onPress(() => save('a'));",
  'a handler with a body that gives it back': "onPress(() => { if (maybe) return; return save('a'); });",
  'a handler passed by name': 'const pressed = () => saved;\nonPress(pressed);',
  'an optional handler in an object': "onSettle({ done: () => save('a') });",
};

const RUN: Record<string, string> = {
  'one that is run': "Effect.runFork(save('a'));",
  'one that is yielded': "export const run = Effect.gen(function* () { yield* save('a'); });",
  'one that is returned': "export const run = () => save('a');",
  'one that is kept': 'let next = saved;\nnext = Effect.void;\nexport { next };',
  'one composed with another': "export const run = saved.pipe(Effect.flatMap(() => save('a')));",
  'a handler that runs it': "onPress(() => { Effect.runFork(save('a')); });",
  'an Exit that nobody reads': "Effect.runSyncExit(Effect.fail('no'));",
  'a Promise': 'export const run = async () => { await Promise.resolve(); };',
};

describe('unrunEffects', () => {
  const cases = [...Object.entries(FORGOTTEN), ...Object.entries(RUN)];
  const fileOf = (name: string) => `case${cases.findIndex(([known]) => known === name)}.ts`;
  let project = '';
  let problems: string[] = [];

  beforeAll(() => {
    project = realpathSync(mkdtempSync(join(tmpdir(), 'meetcal-unrun-effects-')));
    symlinkSync(join(REPOSITORY_ROOT, 'node_modules'), join(project, 'node_modules'));
    mkdirSync(join(project, 'src'));
    const compilerOptions = { strict: true, target: 'ESNext', module: 'ESNext', moduleResolution: 'Bundler', lib: ['ESNext', 'DOM'], types: [] };
    writeFileSync(join(project, 'tsconfig.json'), JSON.stringify({ compilerOptions, include: ['src'] }));
    for (const [name, source] of cases) writeFileSync(join(project, 'src', fileOf(name)), `${DECLARATIONS}${source}\n`);
    problems = unrunEffects(project);
  }, TYPE_CHECK_TIMEOUT_MS);

  afterAll(() => rmSync(project, { recursive: true, force: true }));

  const problemsWith = (name: string) => problems.filter((problem) => problem.startsWith(`src/${fileOf(name)}:`));

  it.each(Object.keys(FORGOTTEN))('reports %s', (name) => {
    expect(problemsWith(name)).toEqual([expect.stringContaining('so it never runs')]);
  });

  it.each(Object.keys(RUN))('accepts %s', (name) => {
    expect(problemsWith(name)).toEqual([]);
  });

  it('checks only the files it is given', () => {
    const [first = ''] = Object.keys(FORGOTTEN);
    expect(unrunEffects(project, [`src/${fileOf(first)}`])).toEqual(problemsWith(first));
  }, TYPE_CHECK_TIMEOUT_MS);
});
