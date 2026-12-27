import { setTimeout as pause } from 'node:timers/promises';

import { errorMessage } from '../../convex/lib/errors';
import { candidateProblems, currentCandidate, DEFAULT_BRANCH, gh, viewPull } from './repository';

const STATUS_CONTEXT = 'orb/full-ci';
const MOST_ATTEMPTS = 5;
const RETRY_MS = 3_000;
const ANOTHER_MERGE_LANDED_FIRST = /base branch was modified/i;

const pullProblems = (pull: number, head: string): string[] => {
  const { state, isDraft, baseRefName, headRefOid } = viewPull(pull, 'state,isDraft,baseRefName,headRefOid');
  return [
    ...(state === 'OPEN' ? [] : [`#${pull} is ${String(state)}`]),
    ...(isDraft === false ? [] : [`#${pull} is a draft`]),
    ...(baseRefName === DEFAULT_BRANCH ? [] : [`#${pull} merges into ${String(baseRefName)}, not ${DEFAULT_BRANCH}`]),
    ...(headRefOid === head ? [] : [`#${pull} is at ${String(headRefOid)} on GitHub, not the checked-out ${head}`]),
  ];
};

const publishStatus = (head: string) => {
  try {
    gh('api', '--silent', `repos/{owner}/{repo}/statuses/${head}`, '-f', 'state=success', '-f', `context=${STATUS_CONTEXT}`, '-f', 'description=Full CI passed on this commit');
  } catch (error) {
    console.error(`[gate] Could not publish the ${STATUS_CONTEXT} status: ${errorMessage(error)}`);
  }
};

export const mergePull = async (pull: number): Promise<number> => {
  for (let attempt = 1; ; attempt += 1) {
    const candidate = currentCandidate();
    const problems = [...pullProblems(pull, candidate.head), ...candidateProblems(candidate)];
    for (const problem of problems) console.error(`[gate] Blocked: ${problem}`);
    if (problems.length > 0) return 1;
    if (attempt === 1) publishStatus(candidate.head);
    try {
      gh('pr', 'merge', String(pull), '--squash', '--match-head-commit', candidate.head);
      console.log(`[gate] Merged #${pull} at ${candidate.head}`);
      return 0;
    } catch (error) {
      if (attempt === MOST_ATTEMPTS || !ANOTHER_MERGE_LANDED_FIRST.test(errorMessage(error))) throw error;
      console.log(`[gate] Another merge landed first: trying again`);
      await pause(RETRY_MS);
    }
  }
};
