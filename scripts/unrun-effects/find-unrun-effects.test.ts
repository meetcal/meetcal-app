import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { unrunEffects } from './find-unrun-effects';

const REPOSITORY_ROOT = join(__dirname, '..', '..');
const TYPE_CHECK_TIMEOUT_MS = 60_000;

const DECLARATIONS = `import * as Effect from 'effect/Effect';
import { Alert, Pressable, TextInput } from 'react-native';
declare const saved: Effect.Effect<void>;
declare const save: (id: string) => Effect.Effect<void>;
declare const onPress: (handler: () => void) => void;
declare const onSettle: (handlers: { done?: () => void }) => void;
declare const maybe: boolean;
declare const ids: string[];
export const used = [Alert, Pressable, TextInput];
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
  'a handler in shorthand': "const done = () => save('a');\nonSettle({ done });",
  'a handler written as a method': "onSettle({ done() { return save('a'); } });",
  'a handler with a declared type': "export const pressed: () => void = () => save('a');",
  'a handler that a function answers': "export const usePressed = (): (() => void) => () => save('a');",
  'a press on a button': "export const button = <Pressable onPress={() => save('a')} />;",
  'a press passed by name': 'const pressed = () => saved;\nexport const button = <Pressable onLongPress={pressed} />;',
  'a press chosen by a condition': 'export const button = <Pressable onPress={maybe ? save : undefined} />;',
  'a press behind a condition': "const pressed = () => save('a');\nexport const button = <Pressable onPress={maybe ? pressed : null} />;",
  'a handler with a fallback': 'declare const other: (() => void) | undefined;\nonSettle({ done: other ?? (() => saved) });',
  'a named handler with a fallback': 'declare const other: (() => void) | undefined;\nconst done = () => saved;\nonSettle({ done: other ?? done });',
  'a named handler said to be there': 'declare const done: (() => Effect.Effect<void>) | undefined;\nonPress(done!);',
  'an alert button chosen by a condition': "Alert.alert('Remove', '', [{ text: 'Remove', onPress: maybe ? () => save('a') : undefined }]);",
  'a named value with a declared type': 'const pressing = () => saved;\nexport const pressed: () => void = pressing;',
  'a named handler that a function answers': 'const pressing = () => saved;\nexport function usePressed(): () => void { return pressing; }',
  'a typed error that nobody fails with': "import * as Data from 'effect/Data';\nclass Failed extends Data.TaggedError('Failed') {}\nexport const run = Effect.gen(function* () { if (maybe) new Failed(); yield* saved; });",
  'typed text': 'export const field = <TextInput onChangeText={save} />;',
  'a button of an alert': "Alert.alert('Remove', '', [{ text: 'Remove', onPress: () => save('a') }]);",
  'a list of them': 'ids.map((id) => save(id));',
  'one inside another that runs': "Effect.runFork(saved.pipe(Effect.map(() => save('a'))));",
  'one inside another that runs as a Promise': "export const run = async () => { await Effect.runPromise(Effect.sync(() => save('a'))); };",
};

const RUN: Record<string, string> = {
  'one that is run': "Effect.runFork(save('a'));",
  'one that is yielded': "export const run = Effect.gen(function* () { yield* save('a'); });",
  'one that is returned': "export const run = () => save('a');",
  'one that is kept': 'let next = saved;\nnext = Effect.void;\nexport { next };',
  'one kept behind a condition': 'let next = saved;\nmaybe && (next = Effect.void);\nexport { next };',
  'a list that runs': 'Effect.runFork(Effect.all(ids.map((id) => save(id))));',
  'a press that runs it': "export const button = <Pressable onPress={() => { Effect.runFork(save('a')); }} />;",
  'an Effect made ready to run later': 'export const ready = Effect.runSync(Effect.cached(saved));',
  'an Error nobody reads': "import * as Data from 'effect/Data';\nclass Failed extends Data.TaggedError('Failed') {}\nexport const run = async (failing: Promise<Failed>) => { await failing; };",
  'one composed with another': "export const run = saved.pipe(Effect.flatMap(() => save('a')));",
  'a handler that runs it': "onPress(() => { Effect.runFork(save('a')); });",
  'an Exit that nobody reads': "Effect.runSyncExit(Effect.fail('no'));",
  'a Promise': 'export const run = async () => { await Promise.resolve(); };',
};

describe('unrunEffects', () => {
  const cases = [...Object.entries(FORGOTTEN), ...Object.entries(RUN)];
  const fileOf = (name: string) => `case${cases.findIndex(([known]) => known === name)}.tsx`;
  let project = '';
  let problems: string[] = [];

  beforeAll(() => {
    project = realpathSync(mkdtempSync(join(tmpdir(), 'meetcal-unrun-effects-')));
    symlinkSync(join(REPOSITORY_ROOT, 'node_modules'), join(project, 'node_modules'));
    mkdirSync(join(project, 'src'));
    const compilerOptions = { strict: true, target: 'ESNext', module: 'ESNext', moduleResolution: 'Bundler', lib: ['ESNext', 'DOM'], jsx: 'react-jsx', skipLibCheck: true, types: [] };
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
