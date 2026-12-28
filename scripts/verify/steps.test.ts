import { checksLeftToGitHub, chooseTests, verdict, verifySteps } from './steps';

const namesFor = (...paths: string[]) => verifySteps(paths, []).map(({ name }) => name);

describe('verifySteps', () => {
  it('checks documentation by its references alone', () => {
    expect(namesFor('docs/testing.md')).toEqual(['Doc references', 'Convex callers']);
  });

  it('typechecks Convex with its own project for any app change', () => {
    expect(namesFor('src/lib/logger.ts')).toEqual(expect.arrayContaining(['Lint', 'Typecheck', 'Convex typecheck', 'Twin functions', 'Unrun Effects', 'Convex Effect modules']));
  });

  it('runs the simulation for the functions it drives, not for scrapers', () => {
    expect(namesFor('convex/ingest.ts')).toContain('Convex simulation');
    expect(namesFor('convex/scrapers/usamw.ts')).not.toContain('Convex simulation');
  });

  it('replays the golden scraper snapshots for a scraper, the ingest it writes through and the replay itself', () => {
    for (const path of ['convex/scrapers/usamw.ts', 'convex/ingest.ts', 'scripts/verify-scrapers/run.ts']) expect(namesFor(path)).toContain('Golden scraper snapshots');
    expect(namesFor('src/lib/logger.ts')).not.toContain('Golden scraper snapshots');
  });

  it('checks each Rust surface a change touches in its own folder', () => {
    const rust = verifySteps(['web/src/main.rs'], []).filter(({ program }) => program === 'cargo');
    expect(new Set(rust.map(({ cwd }) => cwd))).toEqual(new Set(['web']));
  });

  it('runs the Rust tests of the surfaces that read a changed wire fixture, without linting their untouched code', () => {
    const names = namesFor('fixtures/wire/meets.json');
    expect(names).toEqual(expect.arrayContaining(['Website tests', 'CLI tests', 'Duplicate code']));
    expect(names).not.toContain('Website clippy');
  });
});

describe('chooseTests', () => {
  it('runs every related test file while there are few', () => {
    expect(chooseTests(['src/lib/a.ts'], ['src/lib/b.test.ts'])).toEqual({ files: ['src/lib/b.test.ts'], leftToGitHub: 0 });
  });

  it('keeps to the tests of the changed modules when a change reaches the whole app, and counts the rest', () => {
    const others = Array.from({ length: 100 }, (_, index) => `src/lib/other${index}.test.ts`);
    expect(chooseTests(['src/lib/a.ts'], ['src/lib/a.test.ts', 'src/lib/a.chaos.test.ts', ...others])).toEqual({
      files: ['src/lib/a.test.ts', 'src/lib/a.chaos.test.ts'],
      leftToGitHub: 100,
    });
  });

  it('finds the tests of a shared Convex module in convex-tests, and never runs none', () => {
    const others = Array.from({ length: 100 }, (_, index) => `convex-tests/other${index}.test.ts`);
    expect(chooseTests(['convex/lib/access.ts'], ['convex-tests/access.test.ts', ...others]).files).toEqual(['convex-tests/access.test.ts']);
    expect(chooseTests(['convex/lib/errors.ts'], others)).toEqual({ files: others.slice(0, 60), leftToGitHub: 40 });
  });
});

describe('verdict', () => {
  it('says what it left to GitHub', () => {
    const left = checksLeftToGitHub(['web/Cargo.lock'], 26);
    expect(verdict([{ name: 'Lint', outcome: 'passed', detail: '' }], left)).toBe(
      'Passed 1 checks. Left to GitHub: 26 more test files that reach this change, the web dependency audit.',
    );
  });

  it('says that a file every unit test loads needs the whole suite', () => {
    expect(checksLeftToGitHub(['jest.setup.js', 'metro/plain-effect-yields.js'], 0)).toEqual([
      'every unit test, since each one loads jest.setup.js and metro/plain-effect-yields.js',
    ]);
    expect(checksLeftToGitHub(['src/lib/logger.ts'], 0)).toEqual([]);
  });

  it('never counts a check that could not run as passed', () => {
    const text = verdict([
      { name: 'Lint', outcome: 'passed', detail: '' },
      { name: 'CLI tests', outcome: 'not run', detail: 'cargo is not installed' },
    ]);
    expect(text).toContain('Passed 1 checks.');
    expect(text).toContain('Not run here: CLI tests');
  });

  it('names what failed', () => {
    expect(verdict([{ name: 'Lint', outcome: 'failed', detail: '' }])).toBe('Failed: Lint.');
  });
});
