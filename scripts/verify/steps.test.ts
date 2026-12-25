import { chooseTests, verdict, verifySteps } from './steps';

const namesFor = (...paths: string[]) => verifySteps(paths, []).map(({ name }) => name);

describe('verifySteps', () => {
  it('checks documentation by its references alone', () => {
    expect(namesFor('docs/testing.md')).toEqual(['Doc references', 'Convex callers']);
  });

  it('typechecks Convex with its own project for any app change', () => {
    expect(namesFor('src/lib/logger.ts')).toEqual(expect.arrayContaining(['Lint', 'Typecheck', 'Convex typecheck', 'Twin functions']));
  });

  it('runs the simulation for the functions it drives, not for scrapers', () => {
    expect(namesFor('convex/ingest.ts')).toContain('Convex simulation');
    expect(namesFor('convex/scrapers/usamw.ts')).not.toContain('Convex simulation');
  });

  it('checks each Rust surface a change touches in its own folder', () => {
    const rust = verifySteps(['web/src/main.rs'], []).filter(({ program }) => program === 'cargo');
    expect(new Set(rust.map(({ cwd }) => cwd))).toEqual(new Set(['web']));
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
});

describe('verdict', () => {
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
