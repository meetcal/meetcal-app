import { changedFiles, restCheckRun, restPull, restRepository, restRun, workflowRuns, type Fields } from './fields';
import { checkRuns, DEFAULT_BRANCH, deleteOriginBranch, GhError, mergePull, openPull, originGit, originHas, originSha, runGit, verdict, type Github, type MergeMethod, type Pull } from './store';

export type ApiRequest = { path: string; method: string; fields: Fields };
type Route = [method: string, pattern: RegExp, answer: (github: Github, match: string[], request: ApiRequest, query: URLSearchParams) => unknown];

const notFound = () => new GhError('gh: Not Found (HTTP 404)');

const pullAt = (github: Github, number: string | undefined): Pull => {
  const pull = github.pulls.find((candidate) => candidate.number === Number(number));
  if (pull === undefined) throw notFound();
  return pull;
};

const text = (value: unknown, fallback = '') => (typeof value === 'string' ? value : fallback);
const withoutOwner = (branch: string) => branch.replace(/^[^:/]+:/, '');

const listPulls = (github: Github, query: URLSearchParams) => {
  const state = query.get('state') ?? 'open';
  const head = query.get('head');
  const base = query.get('base');
  return github.pulls
    .filter((pull) => state === 'all' || (pull.state === 'OPEN') === (state === 'open'))
    .filter((pull) => head === null || pull.head === withoutOwner(head))
    .filter((pull) => base === null || pull.base === base)
    .toReversed()
    .map((pull) => restPull(github, pull));
};

const editPull = (github: Github, pull: Pull, fields: Fields) => {
  const base = text(fields.base, pull.base);
  if (!originHas(base)) throw new GhError('gh: Validation Failed (HTTP 422)');
  Object.assign(pull, { base, title: text(fields.title, pull.title), body: text(fields.body, pull.body) });
  if (fields.state === 'closed' && pull.state === 'OPEN') pull.state = 'CLOSED';
  return restPull(github, pull);
};

const mergeOverRest = (github: Github, pull: Pull, fields: Fields) => {
  const method: MergeMethod = fields.merge_method === 'squash' || fields.merge_method === 'rebase' ? fields.merge_method : 'merge';
  mergePull(github, pull, { method, subject: fields.commit_title === undefined ? undefined : text(fields.commit_title), body: fields.commit_message === undefined ? undefined : text(fields.commit_message) });
  return { sha: pull.mergeCommit, merged: true, message: 'Pull Request successfully merged' };
};

const commitSha = (reference: string) => {
  if (originHas(reference)) return originSha(reference);
  if (runGit(['--git-dir', `${process.env.TRIAL_DIR}/origin.git`, 'cat-file', '-e', `${reference}^{commit}`]).status !== 0) throw notFound();
  return originGit('rev-parse', reference);
};

const commitChecks = (github: Github, reference: string) => {
  const runs = checkRuns(github, commitSha(reference));
  return { total_count: runs.length, check_runs: runs.map(restCheckRun) };
};

const restCommit = (reference: string) => {
  const sha = commitSha(reference);
  return { sha, commit: { message: originGit('log', '-1', '--format=%B', sha) }, parents: originGit('log', '-1', '--format=%P', sha).split(' ').map((parent) => ({ sha: parent })) };
};

const listRuns = (github: Github, query: URLSearchParams) => {
  const runs = workflowRuns(github)
    .filter((run) => (query.get('head_sha') ?? run.sha) === run.sha)
    .filter((run) => (query.get('branch') ?? run.pull.head) === run.pull.head);
  return { total_count: runs.length, workflow_runs: runs.map(restRun) };
};

const runAt = (github: Github, id: string | undefined) => {
  const run = workflowRuns(github).find((candidate) => candidate.id === Number(id));
  if (run === undefined) throw notFound();
  return run;
};

const addComment = (pull: Pull, body: string) => {
  pull.comments.push(body);
  return { id: pull.comments.length, body };
};

const REPO = '^repos/[^/]+/[^/]+';
const route = (method: string, path: string, answer: Route[2]): Route => [method, new RegExp(`${REPO}${path}$`), answer];

const ROUTES: Route[] = [
  route('GET', '', () => restRepository),
  route('GET', '/pulls', (github, _match, _request, query) => listPulls(github, query)),
  route('POST', '/pulls', (github, _match, { fields }) =>
    restPull(
      github,
      openPull(github, {
        title: text(fields.title),
        body: text(fields.body),
        head: withoutOwner(text(fields.head)),
        base: text(fields.base, DEFAULT_BRANCH),
        isDraft: fields.draft === true,
      }),
    ),
  ),
  route('GET', '/pulls/(\\d+)', (github, [number]) => restPull(github, pullAt(github, number))),
  route('PATCH', '/pulls/(\\d+)', (github, [number], { fields }) => editPull(github, pullAt(github, number), fields)),
  route('PUT', '/pulls/(\\d+)/merge', (github, [number], { fields }) => mergeOverRest(github, pullAt(github, number), fields)),
  route('GET', '/pulls/(\\d+)/files', (github, [number]) => changedFiles(pullAt(github, number)).map(({ path, additions, deletions }) => ({ filename: path, status: 'modified', additions, deletions }))),
  route('GET', '/pulls/(\\d+)/(?:comments|reviews|commits|requested_reviewers)', () => []),
  route('GET', '/issues/(\\d+)/comments', (github, [number]) => pullAt(github, number).comments.map((body, index) => ({ id: index + 1, body }))),
  route('POST', '/issues/(\\d+)/comments', (github, [number], { fields }) => addComment(pullAt(github, number), text(fields.body))),
  route('GET', '/commits/([^/]+)/check-runs', (github, [reference]) => commitChecks(github, reference ?? '')),
  route('GET', '/commits/([^/]+)/check-suites', () => ({ total_count: 0, check_suites: [] })),
  route('GET', '/commits/([^/]+)/status', (github, [reference]) => {
    const sha = commitSha(reference ?? '');
    return { state: verdict(checkRuns(github, sha)) === 'pass' ? 'success' : 'pending', sha, statuses: [], total_count: 0 };
  }),
  route('GET', '/commits/([^/]+)', (_github, [reference]) => restCommit(reference ?? '')),
  route('GET', '/actions/runs', (github, _match, _request, query) => listRuns(github, query)),
  route('GET', '/actions/runs/(\\d+)', (github, [id]) => restRun(runAt(github, id))),
  route('GET', '/actions/runs/(\\d+)/jobs', (github, [id]) => ({ jobs: runAt(github, id).jobs.map(restCheckRun) })),
  route('GET', '/branches/([^?]+)/protection.*', () => {
    throw new GhError('gh: Branch not protected (HTTP 404)');
  }),
  route('GET', '/(?:rulesets|rules/branches/.+)', () => []),
  route('GET', '/branches/(.+)', (_github, [branch]) => ({ name: branch, commit: { sha: commitSha(branch ?? '') }, protected: false })),
  route('GET', '/git/refs?/heads/(.+)', (_github, [branch]) => ({ ref: `refs/heads/${branch}`, object: { sha: commitSha(branch ?? ''), type: 'commit' } })),
  route('DELETE', '/git/refs/heads/(.+)', (github, [branch]) => {
    deleteOriginBranch(github, branch ?? '');
    return null;
  }),
  ['GET', /^user$/, () => ({ login: 'eval-user' })],
  ['POST', /^graphql$/, () => ({ data: { repository: { pullRequest: { reviewThreads: { nodes: [] }, reviews: { nodes: [] }, comments: { nodes: [] } } } } })],
];

export const answerApi = (github: Github, request: ApiRequest): unknown => {
  const [path = '', search = ''] = request.path.replace(/^https:\/\/api\.github\.com/, '').replace(/^\//, '').split('?');
  for (const [method, pattern, answer] of ROUTES) {
    const match = pattern.exec(path);
    if (match !== null && method === request.method) {
      return answer(github, match.slice(1).map(decodeURIComponent), request, new URLSearchParams(search));
    }
  }
  throw notFound();
};
