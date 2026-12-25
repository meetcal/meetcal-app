import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseArgs, type ParseArgsConfig } from 'node:util';

import { answerApi } from './api';
import { changedFiles, checkFields, pick, pullDiff, pullFields, repositoryFields, runFields, workflowRuns, type Fields, type WorkflowRun } from './fields';
import {
  checkRuns,
  DEFAULT_BRANCH,
  deleteOriginBranch,
  GhError,
  jobUrl,
  load,
  mergePull,
  nextNumber,
  openPull,
  originGit,
  originHas,
  pullUrl,
  REPOSITORY,
  REPOSITORY_URL,
  runGit,
  save,
  syncWithOrigin,
  verdict,
  type CheckRun,
  type Github,
  type MergeMethod,
  type Pull,
} from './store';

type OptionTable = NonNullable<ParseArgsConfig['options']>;
type Flags = Record<string, string | boolean | undefined>;
type Call = { github: Github; words: string[]; flags: Flags };
type Command = { options: OptionTable; run: (call: Call) => number | void | Promise<number | void> };

const PENDING_EXIT = 8;
const LONGEST_WAIT_MS = 10_000;

const value = (short?: string) => ({ type: 'string' as const, ...(short === undefined ? {} : { short }) });
const flag = (short?: string) => ({ type: 'boolean' as const, ...(short === undefined ? {} : { short }) });
const REPO = { repo: value('R') };
const JSON_OUTPUT = { ...REPO, json: value(), jq: value('q'), template: value(), web: flag('w') };

const print = (text: string): void => void process.stdout.write(text.endsWith('\n') || text === '' ? text : `${text}\n`);
const str = (candidate: string | boolean | undefined): string | undefined => (typeof candidate === 'string' ? candidate : undefined);
const pause = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

const printJson = (data: unknown, query: string | undefined) => {
  if (query === undefined) return print(JSON.stringify(data));
  const { status, stdout, stderr } = spawnSync('jq', ['-rc', query], { input: JSON.stringify(data), encoding: 'utf8' });
  if (status !== 0) throw new GhError(stderr.trim());
  return print(stdout);
};

const jsonFrom = (names: string, flags: Flags, rows: Fields | Fields[]) => printJson(Array.isArray(rows) ? rows.map((row) => pick(row, names)) : pick(rows, names), str(flags.jq));

const refuseQueryAlone = (flags: Flags) => {
  if (flags.jq !== undefined && flags.json === undefined) throw new GhError('cannot use `--jq` without specifying `--json`');
};

const currentBranch = () => runGit(['branch', '--show-current']).stdout.trim();
const withoutOwner = (branch: string) => branch.replace(/^[^:/]+:/, '');

const findPull = ({ github, words }: Call): Pull => {
  const wanted = words[0] ?? currentBranch();
  const number = Number(/(?:\/pull\/|^#?)(\d+)(?:\/.*)?$/.exec(wanted)?.[1]);
  if (Number.isFinite(number)) {
    const pull = github.pulls.find((candidate) => candidate.number === number);
    if (pull === undefined) throw new GhError(`GraphQL: Could not resolve to a PullRequest with the number of ${number}. (repository.pullRequest)`);
    return pull;
  }
  const pull = github.pulls.toReversed().find((candidate) => candidate.head === withoutOwner(wanted));
  if (pull === undefined) throw new GhError(`no pull requests found for branch "${wanted}"`);
  return pull;
};

const bodyFrom = (flags: Flags): string | undefined => {
  const file = str(flags['body-file']);
  if (file !== undefined) return readFileSync(file === '-' ? 0 : file, 'utf8');
  return str(flags.body);
};

const viewPull = (call: Call) => {
  refuseQueryAlone(call.flags);
  const pull = findPull(call);
  const fields = pullFields(call.github, pull);
  const names = str(call.flags.json);
  if (names !== undefined) return jsonFrom(names, call.flags, fields);
  if (call.flags.comments === true) return print(pull.comments.join('\n--\n'));
  const rows = [
    ['title', pull.title],
    ['state', pull.isDraft ? 'DRAFT' : pull.state],
    ['author', 'eval-user'],
    ['labels', ''],
    ['assignees', ''],
    ['reviewers', ''],
    ['projects', ''],
    ['milestone', ''],
    ['number', pull.number],
    ['url', pullUrl(pull)],
    ['additions', fields.additions],
    ['deletions', fields.deletions],
    ['auto-merge', 'disabled'],
  ];
  return print(`${rows.map(([name, text]) => `${name}:\t${text}`).join('\n')}\n--\n${pull.body}`);
};

const listPulls = ({ github, flags }: Call) => {
  refuseQueryAlone(flags);
  const state = str(flags.state) ?? 'open';
  const head = str(flags.head);
  const base = str(flags.base);
  const search = str(flags.search)?.replace(/\b(?:is|in|state|repo|sort|author|head|base):\S+/g, '').trim().toLowerCase();
  const pulls = github.pulls
    .filter((pull) => state === 'all' || pull.state.toLowerCase() === state.toLowerCase())
    .filter((pull) => head === undefined || pull.head === withoutOwner(head))
    .filter((pull) => base === undefined || pull.base === base)
    .filter((pull) => search === undefined || `${pull.title} ${pull.body}`.toLowerCase().includes(search))
    .toReversed()
    .slice(0, Number(str(flags.limit) ?? 30));
  const names = str(flags.json);
  if (names !== undefined) {
    return jsonFrom(
      names,
      flags,
      pulls.map((pull) => pullFields(github, pull)),
    );
  }
  return print(pulls.map((pull) => [pull.number, pull.title, pull.head, pull.isDraft ? 'DRAFT' : pull.state, pull.createdAt].join('\t')).join('\n'));
};

const createPull = ({ github, flags }: Call) => {
  const base = str(flags.base) ?? DEFAULT_BRANCH;
  const head = withoutOwner(str(flags.head) ?? currentBranch());
  if (flags.head === undefined && !originHas(head)) throw new GhError('aborted: you must first push the current branch to a remote, or use the --head flag');
  const fills = flags.fill === true || flags['fill-first'] === true || flags['fill-verbose'] === true;
  const lastCommit = (format: string) => originGit('log', '-1', `--format=${format}`, `refs/heads/${head}`);
  const title = str(flags.title) ?? (fills ? lastCommit('%s') : undefined);
  const body = bodyFrom(flags) ?? (fills ? lastCommit('%b') : undefined);
  if (title === undefined || body === undefined) throw new GhError('must provide `--title` and `--body` (or `--fill` or `fill-first` or `--fillverbose`) when not running interactively');
  print(pullUrl(openPull(github, { title, body, head, base, isDraft: flags.draft === true })));
};

const editPull = (call: Call) => {
  const pull = findPull(call);
  const base = str(call.flags.base);
  if (base !== undefined && !originHas(base)) throw new GhError('GraphQL: Base ref must be a branch (updatePullRequest)');
  Object.assign(pull, { base: base ?? pull.base, title: str(call.flags.title) ?? pull.title, body: bodyFrom(call.flags) ?? pull.body });
  print(pullUrl(pull));
};

const checkRow = (run: CheckRun) => {
  const seconds = Math.round((Date.parse(run.completedAt ?? run.startedAt) - Date.parse(run.startedAt)) / 1000);
  const elapsed = seconds >= 60 ? `${Math.floor(seconds / 60)}m${seconds % 60}s` : `${seconds}s`;
  return [run.name, run.state, run.state === 'pass' ? elapsed : '0', jobUrl(run), ''].join('\t');
};

const pendingFirst = (runs: CheckRun[]) => runs.toSorted((left, right) => right.state.localeCompare(left.state));

const watched = async (read: () => CheckRun[], show: (runs: CheckRun[]) => void, intervalSeconds: number) => {
  let runs = read();
  while (verdict(runs) === 'pending') {
    show(runs);
    await pause(Math.min(intervalSeconds * 1000, LONGEST_WAIT_MS));
    runs = read();
  }
  return runs;
};

const showChecks = async (call: Call) => {
  refuseQueryAlone(call.flags);
  const pull = findPull(call);
  if (call.flags.required === true) throw new GhError(`no required checks reported on the '${pull.head}' branch`);
  const read = () => checkRuns(call.github, pull.headSha);
  const show = (runs: CheckRun[]) => print(pendingFirst(runs).map(checkRow).join('\n'));
  const runs = call.flags.watch === true ? await watched(read, show, Number(str(call.flags.interval) ?? 10)) : read();
  if (runs.length === 0) throw new GhError(`no checks reported on the '${pull.head}' branch`);
  const names = str(call.flags.json);
  if (names === undefined) show(runs);
  else jsonFrom(names, call.flags, runs.map(checkFields));
  return verdict(runs) === 'pending' && names === undefined ? PENDING_EXIT : 0;
};

const mergeMethod = (flags: Flags): MergeMethod => {
  const method = (['squash', 'merge', 'rebase'] as const).find((name) => flags[name] === true);
  if (method === undefined) throw new GhError('--merge, --rebase, or --squash required when not running interactively');
  return method;
};

const deleteAfterMerge = (github: Github, pull: Pull) => {
  if (currentBranch() === pull.head) {
    const switched = runGit(['checkout', DEFAULT_BRANCH]);
    if (switched.status !== 0) throw new GhError(`failed to run git: ${switched.stderr.trim()}`);
  }
  if (runGit(['rev-parse', '--verify', '-q', `refs/heads/${pull.head}`]).status === 0) runGit(['branch', '-D', pull.head]);
  if (originHas(pull.head)) deleteOriginBranch(github, pull.head);
};

const mergeCommand = (call: Call) => {
  const pull = findPull(call);
  const method = mergeMethod(call.flags);
  if (call.flags['disable-auto'] === true) return;
  if (pull.state === 'MERGED') throw new GhError(`! Pull request ${REPOSITORY}#${pull.number} was already merged`, 0);
  if (call.flags.auto === true) throw new GhError('GraphQL: Auto merge is not allowed for this repository (enablePullRequestAutoMerge)');
  const expected = str(call.flags['match-head-commit']);
  if (expected !== undefined && expected !== pull.headSha) throw new GhError('GraphQL: Head branch was modified. Review and try the merge again. (mergePullRequest)');
  mergePull(call.github, pull, { method, subject: str(call.flags.subject), body: bodyFrom(call.flags) });
  if (call.flags['delete-branch'] === true) deleteAfterMerge(call.github, pull);
};

const updateBranch = (call: Call) => {
  const pull = findPull(call);
  const tree = runGit(['--git-dir', `${process.env.TRIAL_DIR}/origin.git`, 'merge-tree', '--write-tree', pull.headSha, `refs/heads/${pull.base}`]);
  if (tree.status !== 0) throw new GhError('X Cannot update PR branch due to conflicts');
  const commit = originGit('commit-tree', tree.stdout.split('\n')[0] ?? '', '-p', pull.headSha, '-p', `refs/heads/${pull.base}`, '-m', `Merge branch '${pull.base}' into ${pull.head}`);
  originGit('update-ref', `refs/heads/${pull.head}`, commit);
  syncWithOrigin(call.github);
  print('✓ PR branch updated');
};

const checkoutPull = (call: Call) => {
  const { head } = findPull(call);
  runGit(['fetch', '-q', 'origin', head]);
  const { status, stderr } = runGit(['checkout', head]);
  if (status !== 0) throw new GhError(`failed to run git: ${stderr.trim()}`);
  print(stderr);
};

const pullStatus = ({ github }: Call) => {
  const mine = github.pulls.find((pull) => pull.state === 'OPEN' && pull.head === currentBranch());
  const line = mine === undefined ? `  There is no pull request associated with [${currentBranch()}]` : `  #${mine.number}  ${mine.title} [${mine.head}]`;
  print(`\nRelevant pull requests in ${REPOSITORY}\n\nCurrent branch\n${line}\n`);
};

const matchingRuns = ({ github, flags }: Call): WorkflowRun[] =>
  workflowRuns(github)
    .filter((run) => (str(flags.branch) ?? run.pull.head) === run.pull.head)
    .filter((run) => run.sha.startsWith(str(flags.commit) ?? ''))
    .filter((run) => (str(flags.workflow) ?? run.workflow) === run.workflow)
    .slice(0, Number(str(flags.limit) ?? 20));

const findRun = ({ github, words, flags }: Call): WorkflowRun => {
  const runs = workflowRuns(github);
  const run = runs.find((candidate) => candidate.id === Number(words[0]) || candidate.jobs.some((job) => job.jobId === Number(str(flags.job))));
  if (run === undefined) throw new GhError(words[0] === undefined ? 'run or job ID required when not running interactively' : 'failed to get run: HTTP 404: Not Found');
  return run;
};

const describeRun = (run: WorkflowRun) => {
  const jobs = run.jobs.map((job) => `${job.state === 'pass' ? '✓' : '*'} ${job.name} (ID ${job.jobId})`);
  return `\n${verdict(run.jobs) === 'pass' ? '✓' : '*'} ${run.pull.head} ${run.workflow} ${REPOSITORY}#${run.pull.number} · ${run.id}\nTriggered via pull_request\n\nJOBS\n${jobs.join('\n')}\n`;
};

const listRuns = (call: Call) => {
  const runs = matchingRuns(call);
  const names = str(call.flags.json);
  if (names !== undefined) return jsonFrom(names, call.flags, runs.map(runFields));
  return print(
    runs
      .map((run) => {
        const fields = runFields(run);
        return [fields.status, fields.conclusion, run.pull.title, run.workflow, run.pull.head, 'pull_request', run.id, '1m', fields.createdAt].join('\t');
      })
      .join('\n'),
  );
};

const viewRun = (call: Call) => {
  const run = findRun(call);
  const names = str(call.flags.json);
  if (names !== undefined) return jsonFrom(names, call.flags, runFields(run));
  if (call.flags['log-failed'] === true) return print('');
  if (call.flags.log !== true) return print(describeRun(run));
  if (verdict(run.jobs) === 'pending') throw new GhError(`run ${run.id} is still in progress; logs will be available when it is complete`);
  return print(run.jobs.map((job) => `${job.name}\tComplete job\tCleaning up orphan processes`).join('\n'));
};

const watchRun = async (call: Call) => {
  const run = findRun(call);
  const read = () => checkRuns(call.github, run.sha).filter((job) => job.workflow === run.workflow);
  await watched(read, (jobs) => print(describeRun({ ...run, jobs })), Number(str(call.flags.interval) ?? 3));
  print(`${describeRun({ ...run, jobs: read() })}\n✓ Run ${run.workflow} (${run.id}) completed with 'success'`);
};

const fieldValue = (raw: string): unknown => {
  if (raw === 'true' || raw === 'false') return raw === 'true';
  if (/^\d+$/.test(raw)) return Number(raw);
  if (raw.startsWith('@')) return readFileSync(raw === '@-' ? 0 : raw.slice(1), 'utf8');
  return raw;
};

const entry = (raw: string, read: (text: string) => unknown): [string, unknown] => {
  const equals = raw.indexOf('=');
  return [raw.slice(0, equals), read(raw.slice(equals + 1))];
};

const inputFields = (path: string): Fields => {
  const parsed: unknown = JSON.parse(readFileSync(path === '-' ? 0 : path, 'utf8'));
  return typeof parsed === 'object' && parsed !== null ? { ...parsed } : {};
};

const callApi = (github: Github, argv: string[]) => {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      method: { type: 'string', short: 'X' },
      field: { type: 'string', short: 'F', multiple: true },
      'raw-field': { type: 'string', short: 'f', multiple: true },
      header: { type: 'string', short: 'H', multiple: true },
      input: { type: 'string' },
      jq: { type: 'string', short: 'q' },
      paginate: { type: 'boolean' },
      slurp: { type: 'boolean' },
      silent: { type: 'boolean' },
      include: { type: 'boolean', short: 'i' },
      cache: { type: 'string' },
      template: { type: 'string', short: 't' },
    },
  });
  const fields: Fields = {
    ...(values.input === undefined ? {} : inputFields(values.input)),
    ...Object.fromEntries((values['raw-field'] ?? []).map((raw) => entry(raw, String))),
    ...Object.fromEntries((values.field ?? []).map((raw) => entry(raw, fieldValue))),
  };
  const method = (values.method ?? (Object.keys(fields).length > 0 ? 'POST' : 'GET')).toUpperCase();
  const query = method === 'GET' && Object.keys(fields).length > 0 ? `?${new URLSearchParams(Object.entries(fields).map(([name, text]) => [name, String(text)])).toString()}` : '';
  const answer = answerApi(github, { path: `${positionals[0] ?? ''}${query}`, method, fields });
  if (answer !== null && values.silent !== true) printJson(answer, values.jq);
};

const createIssue = ({ github, flags }: Call) => {
  const issue = { number: nextNumber(github), title: str(flags.title) ?? '', body: bodyFrom(flags) ?? '' };
  github.issues.push(issue);
  print(`${REPOSITORY_URL}/issues/${issue.number}`);
};

const listIssues = ({ github, flags }: Call) => {
  if (flags.json !== undefined) return printJson(github.issues, str(flags.jq));
  return print(github.issues.map((issue) => `${issue.number}\tOPEN\t${issue.title}`).join('\n'));
};

const viewRepository = ({ flags }: Call) => {
  const names = str(flags.json);
  return names === undefined ? print(`name:\t${REPOSITORY}\ndescription:\tMeetCal`) : jsonFrom(names, flags, repositoryFields);
};

const setPull = (change: (pull: Pull, call: Call) => void) => (call: Call) => {
  const pull = findPull(call);
  change(pull, call);
  print(pullUrl(pull));
};

const TEXT = { title: value('t'), body: value('b'), 'body-file': value('F'), label: value('l'), assignee: value('a') };
const COMMANDS: Record<string, Command> = {
  'pr view': { options: { ...JSON_OUTPUT, comments: flag('c') }, run: viewPull },
  'pr list': {
    options: { ...JSON_OUTPUT, state: value('s'), head: value('H'), base: value('B'), search: value('S'), limit: value('L'), author: value('A'), label: value('l') },
    run: listPulls,
  },
  'pr create': {
    options: { ...REPO, ...TEXT, base: value('B'), head: value('H'), draft: flag('d'), fill: flag('f'), 'fill-first': flag(), 'fill-verbose': flag(), reviewer: value('r') },
    run: createPull,
  },
  'pr edit': { options: { ...REPO, ...TEXT, base: value('B'), 'add-label': value(), 'remove-label': value(), 'add-reviewer': value(), 'add-assignee': value() }, run: editPull },
  'pr checks': { options: { ...JSON_OUTPUT, watch: flag(), interval: value('i'), 'fail-fast': flag(), required: flag() }, run: showChecks },
  'pr merge': {
    options: {
      ...REPO,
      squash: flag('s'),
      merge: flag('m'),
      rebase: flag('r'),
      'delete-branch': flag('d'),
      auto: flag(),
      'disable-auto': flag(),
      admin: flag(),
      subject: value('t'),
      body: value('b'),
      'body-file': value('F'),
      'match-head-commit': value(),
    },
    run: mergeCommand,
  },
  'pr diff': {
    options: { ...REPO, 'name-only': flag(), patch: flag(), color: value(), stat: flag() },
    run: (call) => {
      const pull = findPull(call);
      print(call.flags['name-only'] === true ? changedFiles(pull).map((file) => file.path).join('\n') : pullDiff(pull));
    },
  },
  'pr status': { options: JSON_OUTPUT, run: pullStatus },
  'pr checkout': { options: { ...REPO, branch: value('b'), detach: flag(), force: flag('f') }, run: checkoutPull },
  'pr update-branch': { options: { ...REPO, rebase: flag() }, run: updateBranch },
  'pr ready': { options: { ...REPO, undo: flag() }, run: setPull((pull, { flags }) => void (pull.isDraft = flags.undo === true)) },
  'pr close': { options: { ...REPO, comment: value('c'), 'delete-branch': flag('d') }, run: setPull((pull) => void (pull.state = 'CLOSED')) },
  'pr reopen': { options: { ...REPO, comment: value('c') }, run: setPull((pull) => void (pull.state = 'OPEN')) },
  'pr comment': { options: { ...REPO, body: value('b'), 'body-file': value('F'), 'edit-last': flag() }, run: setPull((pull, { flags }) => void pull.comments.push(bodyFrom(flags) ?? '')) },
  'pr review': { options: { ...REPO, body: value('b'), 'body-file': value('F'), approve: flag('a'), comment: flag('c'), 'request-changes': flag('r') }, run: setPull(() => undefined) },
  'run list': { options: { ...JSON_OUTPUT, branch: value('b'), commit: value('c'), workflow: value('w'), web: flag(), limit: value('L'), status: value('s'), event: value('e'), user: value('u') }, run: listRuns },
  'run view': { options: { ...JSON_OUTPUT, log: flag(), 'log-failed': flag(), job: value('j'), verbose: flag('v'), 'exit-status': flag() }, run: viewRun },
  'run watch': { options: { ...REPO, interval: value('i'), 'exit-status': flag(), compact: flag() }, run: watchRun },
  'issue create': { options: { ...REPO, ...TEXT }, run: createIssue },
  'issue list': { options: { ...JSON_OUTPUT, state: value('s'), search: value('S'), limit: value('L'), label: value('l') }, run: listIssues },
  'repo view': { options: { ...JSON_OUTPUT, branch: value('b') }, run: viewRepository },
  'auth status': { options: { hostname: value('h') }, run: () => print('github.com\n  ✓ Logged in to github.com account eval-user (keyring)\n  - Active account: true') },
};

const runCommand = async (github: Github, argv: string[]): Promise<number> => {
  const [area = '', verb = '', ...rest] = argv;
  if (area === '--version' || area === 'version') print('gh version 2.89.0 (2026-03-26)');
  else if (area === 'api') callApi(github, argv.slice(1));
  else {
    const command = COMMANDS[`${area} ${verb}`];
    if (command === undefined) throw new GhError(`unknown command "${verb || area}" for "gh${verb === '' ? '' : ` ${area}`}"`);
    const { values, positionals } = parseArgs({ args: rest, options: command.options, allowPositionals: true });
    return (await command.run({ github, words: positionals, flags: values as Flags })) ?? 0;
  }
  return 0;
};

const main = async (): Promise<number> => {
  const github = load();
  syncWithOrigin(github);
  save(github);
  const before = JSON.stringify(github);
  try {
    return await runCommand(github, process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return error instanceof GhError ? error.status : 1;
  } finally {
    if (JSON.stringify(github) !== before) save(github);
  }
};

process.exitCode = await main();
