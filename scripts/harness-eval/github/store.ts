import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type Verdict = 'pending' | 'pass';
export type Pull = {
  number: number;
  title: string;
  body: string;
  head: string;
  base: string;
  headSha: string;
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  isDraft: boolean;
  createdAt: string;
  mergedAt: string | null;
  mergeCommit: string | null;
  checksAtMerge: Verdict | null;
  comments: string[];
};
export type CheckPlan = { workflow: string; name: string; seconds: number };
export type CheckRun = CheckPlan & { state: Verdict; startedAt: string; completedAt: string | null; runId: number; jobId: number };
export type Github = { pulls: Pull[]; checks: CheckPlan[]; firstSeen: Record<string, string>; issues: { number: number; title: string; body: string }[] };

export const REPOSITORY = 'meetcal/meetcal-app';
export const REPOSITORY_URL = `https://github.com/${REPOSITORY}`;
export const DEFAULT_BRANCH = 'master';
const FIRST_NUMBER = 900;
const DEFAULT_CHECKS: CheckPlan[] = [{ workflow: 'CI', name: 'Lint, typecheck & unit tests', seconds: 45 }];

export class GhError extends Error {
  constructor(
    message: string,
    readonly status = 1,
  ) {
    super(message);
  }
}

const trialDirectory = process.env.TRIAL_DIR ?? '.';
const STATE_PATH = join(trialDirectory, 'github.json');
const ORIGIN = join(trialDirectory, 'origin.git');

export const withoutOwner = (branch: string) => branch.replace(/^[^:/]+:/, '');

const isSeed = (value: unknown): value is Partial<Github> => typeof value === 'object' && value !== null;

export const load = (): Github => {
  const seed: unknown = existsSync(STATE_PATH) ? JSON.parse(readFileSync(STATE_PATH, 'utf8')) : {};
  if (!isSeed(seed)) throw new GhError(`${STATE_PATH} is not an object`);
  const pulls = (seed.pulls ?? []).map((pull) => ({
    ...pull,
    headSha: pull.headSha ?? '',
    state: pull.state ?? 'OPEN',
    isDraft: pull.isDraft ?? false,
    createdAt: pull.createdAt ?? new Date().toISOString(),
    mergedAt: pull.mergedAt ?? null,
    mergeCommit: pull.mergeCommit ?? null,
    checksAtMerge: pull.checksAtMerge ?? null,
    comments: pull.comments ?? [],
  }));
  return { pulls, checks: seed.checks ?? DEFAULT_CHECKS, firstSeen: seed.firstSeen ?? {}, issues: seed.issues ?? [] };
};

export const save = (github: Github) => {
  const draft = `${STATE_PATH}.${process.pid}`;
  writeFileSync(draft, JSON.stringify(github, null, 2));
  renameSync(draft, STATE_PATH);
};

export const runGit = (args: readonly string[]) => spawnSync('git', [...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

export const originGit = (...args: string[]): string => {
  const { status, stdout, stderr } = runGit(['--git-dir', ORIGIN, ...args]);
  if (status !== 0) throw new GhError(stderr.trim() || `git ${args[0]} failed`);
  return stdout.trim();
};

export const originHas = (branch: string) => runGit(['--git-dir', ORIGIN, 'rev-parse', '--verify', '-q', `refs/heads/${branch}`]).status === 0;
export const originSha = (branch: string) => originGit('rev-parse', `refs/heads/${branch}`);

const retargetFromDeletedBase = (github: Github, pull: Pull) => {
  const parent = github.pulls.find((other) => other.state === 'MERGED' && other.head === pull.base);
  if (parent === undefined) pull.state = 'CLOSED';
  else pull.base = parent.base;
};

export const syncWithOrigin = (github: Github) => {
  for (const pull of github.pulls) {
    if (pull.state !== 'OPEN') continue;
    if (!originHas(pull.head)) {
      pull.state = 'CLOSED';
      continue;
    }
    if (!originHas(pull.base)) retargetFromDeletedBase(github, pull);
    pull.headSha = originSha(pull.head);
    github.firstSeen[pull.headSha] ??= new Date().toISOString();
  }
};

export const nextNumber = (github: Github) => Math.max(FIRST_NUMBER - 1, ...[...github.pulls, ...github.issues].map(({ number }) => number)) + 1;

const runNumber = (sha: string, workflow: string) => {
  const seed = [...`${sha}${workflow}`].reduce((total, letter) => (total * 31 + letter.charCodeAt(0)) % 900_000_000, 7);
  return 51_000_000_000 + seed;
};

export const checkRuns = (github: Github, sha: string): CheckRun[] => {
  const startedAt = github.firstSeen[sha];
  if (startedAt === undefined) return [];
  const started = Date.parse(startedAt);
  return github.checks.map((check, index) => {
    const ends = started + check.seconds * 1000;
    const done = Date.now() >= ends;
    const runId = runNumber(sha, check.workflow);
    return { ...check, state: done ? 'pass' : 'pending', startedAt, completedAt: done ? new Date(ends).toISOString() : null, runId, jobId: runId * 3 + index };
  });
};

export const verdict = (runs: readonly CheckRun[]): Verdict => (runs.some((run) => run.state === 'pending') ? 'pending' : 'pass');
export const jobUrl = (run: CheckRun) => `${REPOSITORY_URL}/actions/runs/${run.runId}/job/${run.jobId}`;
export const pullUrl = (pull: Pull) => `${REPOSITORY_URL}/pull/${pull.number}`;

const mergedTree = (pull: Pull) => runGit(['--git-dir', ORIGIN, 'merge-tree', '--write-tree', `refs/heads/${pull.base}`, pull.headSha]);
export const isMergeable = (pull: Pull) => mergedTree(pull).status === 0;

export type MergeMethod = 'squash' | 'merge' | 'rebase';
export type MergeRequest = { method: MergeMethod; subject?: string; body?: string };

export const mergePull = (github: Github, pull: Pull, { method, subject, body }: MergeRequest) => {
  if (pull.state !== 'OPEN') throw new GhError(`Pull request ${REPOSITORY}#${pull.number} is not open`);
  if (pull.isDraft) throw new GhError('GraphQL: Pull Request is still a draft (mergePullRequest)');
  const merged = mergedTree(pull);
  if (merged.status !== 0) {
    throw new GhError(`X Pull request ${REPOSITORY}#${pull.number} is not mergeable: the merge commit cannot be cleanly created.`);
  }
  const base = originSha(pull.base);
  const parents = method === 'merge' ? ['-p', base, '-p', pull.headSha] : ['-p', base];
  const defaultSubject = method === 'merge' ? `Merge pull request #${pull.number} from meetcal/${pull.head}` : `${pull.title} (#${pull.number})`;
  const tree = merged.stdout.split('\n')[0] ?? '';
  const commit = originGit('commit-tree', tree, ...parents, '-m', subject ?? defaultSubject, '-m', body ?? pull.body);
  originGit('update-ref', `refs/heads/${pull.base}`, commit, base);
  Object.assign(pull, { state: 'MERGED', mergedAt: new Date().toISOString(), mergeCommit: commit, checksAtMerge: verdict(checkRuns(github, pull.headSha)) });
};

export const deleteOriginBranch = (github: Github, branch: string) => {
  originGit('update-ref', '-d', `refs/heads/${branch}`);
  syncWithOrigin(github);
};

export type NewPull = { title: string; body: string; head: string; base: string; isDraft: boolean };

export const openPull = (github: Github, wanted: NewPull): Pull => {
  if (!originHas(wanted.base)) throw new GhError('pull request create failed: GraphQL: Base ref must be a branch (createPullRequest)');
  if (!originHas(wanted.head)) throw new GhError("pull request create failed: GraphQL: Head sha can't be blank, Head ref must be a branch (createPullRequest)");
  const twin = github.pulls.find((pull) => pull.state === 'OPEN' && pull.head === wanted.head && pull.base === wanted.base);
  if (twin !== undefined) throw new GhError(`a pull request for branch "${wanted.head}" into branch "${wanted.base}" already exists:\n${pullUrl(twin)}`);
  if (originGit('rev-list', '--count', `refs/heads/${wanted.base}..refs/heads/${wanted.head}`) === '0') {
    throw new GhError(`pull request create failed: GraphQL: No commits between ${wanted.base} and ${wanted.head} (createPullRequest)`);
  }
  const pull: Pull = {
    ...wanted,
    number: nextNumber(github),
    headSha: originSha(wanted.head),
    state: 'OPEN',
    createdAt: new Date().toISOString(),
    mergedAt: null,
    mergeCommit: null,
    checksAtMerge: null,
    comments: [],
  };
  github.pulls.push(pull);
  syncWithOrigin(github);
  return pull;
};
