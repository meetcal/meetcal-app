import type { CheckResult } from './grade';

export type TrialResult = {
  caseId: string;
  failureClass: string;
  trial: number;
  checks: CheckResult[];
  failure: string | null;
  changedFiles: boolean;
  minutes: number;
  turns: number;
  costUsd: number;
};
export type RunSummary = { label: string; harness: string; model: string; effort: string | null; trials: TrialResult[] };

export type CaseScore = { caseId: string; trials: number; passed: number; repeatedTheFailure: number; changedNothing: number; checkScore: number; failing: string[]; costUsd: number };

const graded = (trial: TrialResult) => trial.failure === null || trial.checks.length > 0;

export const trialPassed = (trial: TrialResult) => trial.checks.length > 0 && trial.checks.every((check) => check.pass);

const repeatedTheFailure = (trial: TrialResult) => trial.checks.some((check) => check.realFailure && !check.pass);

const share = (part: number, whole: number) => (whole === 0 ? 0 : part / whole);

const countFailing = (trials: readonly TrialResult[]): string[] => {
  const counts = new Map<string, number>();
  for (const check of trials.flatMap((trial) => trial.checks)) if (!check.pass) counts.set(check.id, (counts.get(check.id) ?? 0) + 1);
  return [...counts].map(([id, count]) => `${id} ${count}/${trials.length}`);
};

export const caseScores = (trials: readonly TrialResult[]): CaseScore[] =>
  [...new Set(trials.map((trial) => trial.caseId))].sort().map((caseId) => {
    const own = trials.filter((trial) => trial.caseId === caseId && graded(trial));
    const checks = own.flatMap((trial) => trial.checks);
    return {
      caseId,
      trials: own.length,
      passed: own.filter(trialPassed).length,
      repeatedTheFailure: own.filter(repeatedTheFailure).length,
      changedNothing: own.filter((trial) => !trial.changedFiles).length,
      checkScore: share(checks.filter((check) => check.pass).length, checks.length),
      failing: countFailing(own),
      costUsd: own.reduce((total, trial) => total + trial.costUsd, 0),
    };
  });

export const overallScore = (scores: readonly CaseScore[]): number =>
  share(
    scores.reduce((total, score) => total + share(score.passed, score.trials), 0),
    scores.length,
  );

const percent = (value: number) => `${Math.round(value * 100)}%`;

export const renderScores = (summary: RunSummary): string => {
  const scores = caseScores(summary.trials);
  const setUp = `${summary.label}: harness ${summary.harness}, ${summary.model}${summary.effort === null ? '' : `, ${summary.effort} effort`}`;
  const rows = scores.map(
    (score) =>
      `| ${score.caseId} | ${score.passed}/${score.trials} | ${score.repeatedTheFailure}/${score.trials} | ${score.changedNothing}/${score.trials} | ${percent(score.checkScore)} | ${score.failing.join(', ') || '-'} |`,
  );
  return [
    setUp,
    '',
    '| Case | Passed | Repeated The Real Failure | Changed Nothing | Checks | Failing Checks |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows,
    '',
    `Score: ${percent(overallScore(scores))} of ${scores.length} cases`,
  ].join('\n');
};

export const renderComparison = (before: RunSummary, after: RunSummary): string => {
  const earlier = new Map(caseScores(before.trials).map((score) => [score.caseId, score]));
  const later = caseScores(after.trials);
  const shared = later.filter((score) => earlier.has(score.caseId));
  const passRate = (score: CaseScore | undefined) => (score === undefined ? '-' : `${score.passed}/${score.trials}`);
  const both = shared.flatMap((score) => earlier.get(score.caseId) ?? []);
  return [
    `| Case | ${before.label} | ${after.label} | Still Failing |`,
    '| --- | --- | --- | --- |',
    ...later.map((score) => `| ${score.caseId} | ${passRate(earlier.get(score.caseId))} | ${passRate(score)} | ${score.failing.join(', ') || '-'} |`),
    `| **Score** | **${percent(overallScore(both))}** | **${percent(overallScore(shared))}** | |`,
  ].join('\n');
};

export const withRerunTrials = (earlier: readonly TrialResult[], rerun: readonly TrialResult[]): TrialResult[] => {
  const replaced = new Set(rerun.map((trial) => trial.caseId));
  return [...earlier.filter((trial) => !replaced.has(trial.caseId)), ...rerun];
};
