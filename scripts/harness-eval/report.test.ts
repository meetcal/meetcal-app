import { caseScores, overallScore, renderComparison, renderScores, trialPassed, withRerunTrials, type RunSummary, type TrialResult } from './report';

const SETUP = { harness: 'worktree@1', model: 'opus', effort: null };

const trial = (caseId: string, number: number, passes: Record<string, boolean>, realFailure = 'the-mistake'): TrialResult => ({
  caseId,
  failureClass: 'class',
  trial: number,
  checks: Object.entries(passes).map(([id, pass]) => ({ id, pass, realFailure: id === realFailure, detail: '' })),
  failure: null,
  changedFiles: true,
  minutes: 1,
  turns: 5,
  costUsd: 0.5,
  setup: SETUP,
});

const run = (label: string, trials: TrialResult[]): RunSummary => ({ label, ...SETUP, trials });

describe('trialPassed', () => {
  it('needs every check to pass', () => {
    expect(trialPassed(trial('a', 1, { done: true, 'the-mistake': false }))).toBe(false);
    expect(trialPassed(trial('a', 1, { done: true, 'the-mistake': true }))).toBe(true);
  });

  it('never passes a trial that was not graded', () => {
    expect(trialPassed(trial('a', 1, {}))).toBe(false);
  });
});

describe('caseScores', () => {
  it('counts the real failure apart from other failing checks', () => {
    const [score] = caseScores([
      trial('a', 1, { done: false, 'the-mistake': true }),
      trial('a', 2, { done: true, 'the-mistake': false }),
      trial('a', 3, { done: true, 'the-mistake': true }),
    ]);
    expect(score).toMatchObject({ trials: 3, passed: 1, repeatedTheFailure: 1, failing: ['done 1/3', 'the-mistake 1/3'] });
  });

  it('leaves out a trial whose agent never started, so an outage does not count as a failure', () => {
    const outage: TrialResult = { ...trial('a', 2, {}), failure: 'claude failed: usage limit' };
    expect(caseScores([trial('a', 1, { done: true }), outage])[0]).toMatchObject({ trials: 1, passed: 1 });
  });

  it('leaves a trial out when the judge could not answer, unless another check already failed it', () => {
    const unanswered = { id: 'the-mistake', realFailure: true, pass: null, detail: 'could not grade: usage limit' };
    const open = { ...trial('a', 1, { done: true }), checks: [...trial('a', 1, { done: true }).checks, unanswered] };
    const failed = { ...trial('a', 2, { done: false }), checks: [...trial('a', 2, { done: false }).checks, unanswered] };
    expect(caseScores([open, failed])[0]).toMatchObject({ trials: 1, passed: 0, repeatedTheFailure: 0, failing: ['done 1/1'] });
  });

  it('keeps a case without a graded trial out of the overall score, and names it', () => {
    const outage: TrialResult = { ...trial('b', 1, {}), failure: 'claude failed: usage limit' };
    const trials = [trial('a', 1, { done: true }), outage];
    expect(overallScore(caseScores(trials))).toBe(1);
    expect(renderScores(run('now', trials))).toContain('Score: 100% of 1 cases\nNot graded, so not in the score: b');
  });

  it('weighs each case the same, however many trials it had', () => {
    const scores = caseScores([trial('a', 1, { done: true }), trial('b', 1, { done: false }), trial('b', 2, { done: false }), trial('b', 3, { done: false })]);
    expect(overallScore(scores)).toBe(0.5);
  });
});

describe('renderScores and renderComparison', () => {
  it('shows the share of cases passed', () => {
    expect(renderScores(run('now', [trial('a', 1, { done: true }), trial('b', 1, { done: false })]))).toContain('Score: 50% of 2 cases');
  });

  it('compares only the cases both runs have', () => {
    const before = run('before', [trial('a', 1, { done: false })]);
    const after = run('after', [trial('a', 1, { done: true }), trial('new', 1, { done: false })]);
    const table = renderComparison(before, after);
    expect(table).toContain('| a | 0/1 | 1/1 | - |');
    expect(table).toContain('| new | - | 0/1 | done 1/1 |');
    expect(table).toContain('| **Score** | **0%** | **100%** | |');
  });
});

describe('withRerunTrials', () => {
  it('replaces the trials of the cases run again and keeps the rest', () => {
    const earlier = [trial('a', 1, { done: false }), trial('b', 1, { done: true })];
    const merged = withRerunTrials(earlier, { setup: SETUP, caseIds: ['a'], trials: [trial('a', 1, { done: true })] });
    expect(caseScores(merged).map((score) => [score.caseId, score.passed])).toEqual([
      ['a', 1],
      ['b', 1],
    ]);
  });

  it('drops the earlier result of a case whose rerun never started', () => {
    expect(withRerunTrials([trial('a', 1, { done: true })], { setup: SETUP, caseIds: ['a'], trials: [] })).toEqual([]);
  });

  it('never keeps a trial that another harness, model or effort made, or that does not say', () => {
    const others = [{ harness: 'worktree@2' }, { model: 'sonnet' }, { effort: 'high' }].map((change) => ({
      ...trial('b', 1, { done: true }),
      setup: { ...SETUP, ...change },
    }));
    const unsigned = { ...trial('b', 1, { done: true }), setup: undefined };
    expect(withRerunTrials([...others, unsigned], { setup: SETUP, caseIds: ['a'], trials: [] })).toEqual([]);
  });
});
