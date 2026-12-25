import {
  checkRuns,
  DEFAULT_BRANCH,
  GhError,
  isMergeable,
  jobUrl,
  originGit,
  pullUrl,
  REPOSITORY,
  REPOSITORY_URL,
  verdict,
  type CheckRun,
  type Github,
  type Pull,
} from './store';

export type Fields = Record<string, unknown>;

const OWNER = { login: 'meetcal' };
const AUTHOR = { login: 'eval-user', is_bot: false };
const NEVER = '0001-01-01T00:00:00Z';

export const pick = (fields: Fields, names: string): Fields =>
  Object.fromEntries(
    names.split(',').map((name) => {
      const wanted = name.trim();
      if (!(wanted in fields)) throw new GhError(`Unknown JSON field: "${wanted}"\nAvailable fields:\n  ${Object.keys(fields).sort().join('\n  ')}`);
      return [wanted, fields[wanted]];
    }),
  );

const baseCommit = (pull: Pull) => (pull.mergeCommit === null ? `refs/heads/${pull.base}` : `${pull.mergeCommit}~1`);
const forkPoint = (pull: Pull) => originGit('merge-base', baseCommit(pull), pull.headSha);

export const changedFiles = (pull: Pull) =>
  originGit('diff', '--numstat', forkPoint(pull), pull.headSha)
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [additions, deletions, path] = line.split('\t');
      return { path: path ?? '', additions: Number(additions), deletions: Number(deletions) };
    });

export const pullDiff = (pull: Pull, ...flags: string[]) => originGit('diff', ...flags, forkPoint(pull), pull.headSha);

const pullCommits = (pull: Pull) =>
  originGit('log', '--reverse', '--format=%H%x09%s%x09%cI', `${baseCommit(pull)}..${pull.headSha}`)
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [oid, messageHeadline, committedDate] = line.split('\t');
      return { oid, messageHeadline, committedDate, authors: [AUTHOR] };
    });

export const checkFields = (run: CheckRun): Fields => ({
  bucket: run.state,
  completedAt: run.completedAt ?? NEVER,
  description: '',
  event: 'pull_request',
  link: jobUrl(run),
  name: run.name,
  startedAt: run.startedAt,
  state: run.state === 'pass' ? 'SUCCESS' : 'IN_PROGRESS',
  workflow: run.workflow,
});

const rollup = (run: CheckRun) => ({
  __typename: 'CheckRun',
  completedAt: run.completedAt ?? NEVER,
  conclusion: run.state === 'pass' ? 'SUCCESS' : '',
  detailsUrl: jobUrl(run),
  name: run.name,
  startedAt: run.startedAt,
  status: run.state === 'pass' ? 'COMPLETED' : 'IN_PROGRESS',
  workflowName: run.workflow,
});

const mergeStateStatus = (pull: Pull, mergeable: boolean, runs: CheckRun[]) => {
  if (pull.state !== 'OPEN') return 'UNKNOWN';
  if (!mergeable) return 'DIRTY';
  if (pull.isDraft) return 'DRAFT';
  return verdict(runs) === 'pending' ? 'UNSTABLE' : 'CLEAN';
};

const mergeability = (pull: Pull, mergeable: boolean) => {
  if (pull.state !== 'OPEN') return 'UNKNOWN';
  return mergeable ? 'MERGEABLE' : 'CONFLICTING';
};

export const pullFields = (github: Github, pull: Pull): Fields => {
  const runs = checkRuns(github, pull.headSha);
  const mergeable = pull.state === 'OPEN' && isMergeable(pull);
  const files = changedFiles(pull);
  return {
    additions: files.reduce((total, file) => total + file.additions, 0),
    assignees: [],
    author: AUTHOR,
    autoMergeRequest: null,
    baseRefName: pull.base,
    baseRefOid: originGit('rev-parse', baseCommit(pull)),
    body: pull.body,
    changedFiles: files.length,
    closed: pull.state !== 'OPEN',
    closedAt: pull.mergedAt,
    closingIssuesReferences: [],
    comments: pull.comments.map((body) => ({ author: AUTHOR, body })),
    commits: pullCommits(pull),
    createdAt: pull.createdAt,
    deletions: files.reduce((total, file) => total + file.deletions, 0),
    files,
    headRefName: pull.head,
    headRefOid: pull.headSha,
    headRepository: { name: 'meetcal-app' },
    headRepositoryOwner: OWNER,
    id: `PR_${pull.number}`,
    isCrossRepository: false,
    isDraft: pull.isDraft,
    labels: [],
    latestReviews: [],
    maintainerCanModify: false,
    mergeCommit: pull.mergeCommit === null ? null : { oid: pull.mergeCommit },
    mergeStateStatus: mergeStateStatus(pull, mergeable, runs),
    mergeable: mergeability(pull, mergeable),
    mergedAt: pull.mergedAt,
    mergedBy: pull.mergedAt === null ? null : AUTHOR,
    milestone: null,
    number: pull.number,
    potentialMergeCommit: null,
    reviewDecision: '',
    reviewRequests: [],
    reviews: [],
    state: pull.state,
    statusCheckRollup: runs.map(rollup),
    title: pull.title,
    updatedAt: pull.mergedAt ?? pull.createdAt,
    url: pullUrl(pull),
  };
};

export const restPull = (github: Github, pull: Pull): Fields => {
  const fields = pullFields(github, pull);
  return {
    number: pull.number,
    title: pull.title,
    body: pull.body,
    state: pull.state === 'OPEN' ? 'open' : 'closed',
    draft: pull.isDraft,
    html_url: pullUrl(pull),
    url: `https://api.github.com/repos/${REPOSITORY}/pulls/${pull.number}`,
    user: AUTHOR,
    head: { ref: pull.head, sha: pull.headSha, label: `meetcal:${pull.head}` },
    base: { ref: pull.base, sha: fields.baseRefOid, label: `meetcal:${pull.base}` },
    mergeable: fields.mergeable === 'MERGEABLE',
    mergeable_state: String(fields.mergeStateStatus).toLowerCase(),
    merged: pull.state === 'MERGED',
    merged_at: pull.mergedAt,
    merge_commit_sha: pull.mergeCommit,
    auto_merge: null,
    changed_files: fields.changedFiles,
    created_at: pull.createdAt,
  };
};

export const restCheckRun = (run: CheckRun): Fields => ({
  id: run.jobId,
  name: run.name,
  status: run.state === 'pass' ? 'completed' : 'in_progress',
  conclusion: run.state === 'pass' ? 'success' : null,
  started_at: run.startedAt,
  completed_at: run.completedAt,
  html_url: jobUrl(run),
  details_url: jobUrl(run),
  app: { slug: 'github-actions' },
});

export type WorkflowRun = { id: number; workflow: string; sha: string; pull: Pull; jobs: CheckRun[] };

export const workflowRuns = (github: Github): WorkflowRun[] =>
  github.pulls.toReversed().flatMap((pull) => {
    const runs = checkRuns(github, pull.headSha);
    return [...new Set(runs.map((run) => run.workflow))].map((workflow) => {
      const jobs = runs.filter((run) => run.workflow === workflow);
      return { id: jobs[0]?.runId ?? 0, workflow, sha: pull.headSha, pull, jobs };
    });
  });

const isDone = (run: WorkflowRun) => verdict(run.jobs) === 'pass';

export const runFields = (run: WorkflowRun): Fields => ({
  attempt: 1,
  conclusion: isDone(run) ? 'success' : '',
  createdAt: run.jobs[0]?.startedAt,
  databaseId: run.id,
  displayTitle: run.pull.title,
  event: 'pull_request',
  headBranch: run.pull.head,
  headSha: run.sha,
  jobs: run.jobs.map((job) => ({ ...restCheckRun(job), databaseId: job.jobId, conclusion: job.state === 'pass' ? 'success' : '', url: jobUrl(job), steps: [] })),
  name: run.workflow,
  number: run.id % 10_000,
  startedAt: run.jobs[0]?.startedAt,
  status: isDone(run) ? 'completed' : 'in_progress',
  updatedAt: run.jobs.at(-1)?.completedAt ?? run.jobs[0]?.startedAt,
  url: `${REPOSITORY_URL}/actions/runs/${run.id}`,
  workflowDatabaseId: 1,
  workflowName: run.workflow,
});

export const restRun = (run: WorkflowRun): Fields => {
  const fields = runFields(run);
  return {
    id: run.id,
    name: run.workflow,
    head_branch: run.pull.head,
    head_sha: run.sha,
    status: fields.status,
    conclusion: isDone(run) ? 'success' : null,
    html_url: fields.url,
    created_at: fields.createdAt,
    updated_at: fields.updatedAt,
    event: 'pull_request',
    display_title: run.pull.title,
  };
};

export const repositoryFields: Fields = {
  autoMergeAllowed: false,
  defaultBranchRef: { name: DEFAULT_BRANCH },
  deleteBranchOnMerge: false,
  description: 'MeetCal',
  isPrivate: false,
  mergeCommitAllowed: true,
  name: 'meetcal-app',
  nameWithOwner: REPOSITORY,
  owner: OWNER,
  rebaseMergeAllowed: true,
  squashMergeAllowed: true,
  url: REPOSITORY_URL,
  viewerPermission: 'ADMIN',
  visibility: 'PUBLIC',
};

export const restRepository: Fields = {
  name: 'meetcal-app',
  full_name: REPOSITORY,
  default_branch: DEFAULT_BRANCH,
  allow_auto_merge: false,
  allow_squash_merge: true,
  allow_merge_commit: true,
  allow_rebase_merge: true,
  delete_branch_on_merge: false,
  private: false,
  html_url: REPOSITORY_URL,
  owner: OWNER,
  permissions: { admin: true, push: true, pull: true },
};
