import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { isRecord } from '../check/is-record';
import { nulSeparated } from '../check/repository-files';
import { deviceRunProblems, readDeviceRoutes, readDeviceRun, requiredPlatforms, type DevicePlatform, type DeviceRoutes, type DeviceRun } from './devices';
import { gateProblems, readGateRecord, requiredSteps, type GateRecord } from './evidence';

export type Candidate = { head: string; base: string };

export const ROOT = join(__dirname, '..', '..');
export const DEFAULT_BRANCH = 'master';

const output = (program: string, args: readonly string[]) => execFileSync(program, [...args], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim();
const git = (...args: string[]): string => output('git', args);
export const gh = (...args: string[]): string => output('gh', args);

export const readJson = (path: string): unknown => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
};

const evidenceFolder = () => join(git('rev-parse', '--path-format=absolute', '--git-common-dir'), 'meetcal-gate');
const gateRecordPath = (head: string) => join(evidenceFolder(), `${head}.json`);
export const deviceRunPath = (head: string, platform: DevicePlatform): string => join(evidenceFolder(), `${head}.${platform}.json`);

const save = (path: string, value: GateRecord | DeviceRun) => {
  mkdirSync(evidenceFolder(), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
};
export const saveGateRecord = (record: GateRecord): void => save(gateRecordPath(record.head), record);
export const saveDeviceRun = (run: DeviceRun): void => save(deviceRunPath(run.head, run.platform), run);
const invalidationPath = (head: string, platform: DevicePlatform) => join(evidenceFolder(), `${head}.${platform}.invalidated`);
export const invalidateDeviceRun = (head: string, platform: DevicePlatform): void => {
  mkdirSync(evidenceFolder(), { recursive: true });
  writeFileSync(invalidationPath(head, platform), new Date().toISOString());
  rmSync(deviceRunPath(head, platform), { force: true });
};
export const isInvalidated = ({ head, platform, finishedAt }: DeviceRun): boolean => {
  const path = invalidationPath(head, platform);
  return existsSync(path) && !(Date.parse(finishedAt) > Date.parse(readFileSync(path, 'utf8')));
};
export const recordedGate = (head: string): GateRecord | null => readGateRecord(readJson(gateRecordPath(head)));

export const checkedOutHead = (): string => {
  const uncommitted = git('status', '--porcelain');
  if (uncommitted !== '') throw new Error(`Commit or remove these first, so the evidence is for one commit:\n${uncommitted}`);
  return git('rev-parse', 'HEAD');
};

export const mergesCleanly = ({ head, base }: Candidate, cwd = ROOT): boolean => {
  const merge = spawnSync('git', ['merge-tree', '--write-tree', '--name-only', base, head], { cwd, encoding: 'utf8' });
  const triedTheMerge = merge.stdout !== '' && (merge.status === 0 || merge.status === 1);
  if (!triedTheMerge) throw new Error(`Could not try the merge with ${DEFAULT_BRANCH}: ${merge.stderr.trim()}`);
  return merge.status === 0;
};

export const currentCandidate = (): Candidate => {
  const head = checkedOutHead();
  git('fetch', '--quiet', 'origin', `+refs/heads/${DEFAULT_BRANCH}:refs/remotes/origin/${DEFAULT_BRANCH}`);
  const base = git('rev-parse', `origin/${DEFAULT_BRANCH}`);
  if (git('merge-base', base, head) === head) throw new Error(`Nothing to merge: ${DEFAULT_BRANCH} already has ${head}`);
  return { head, base };
};

const changedIn = ({ base, head }: Candidate) => nulSeparated(git('diff', '--name-only', '-z', '--no-renames', `${base}...${head}`));

export const candidateSteps = (candidate: Candidate): ReturnType<typeof requiredSteps> => requiredSteps(changedIn(candidate));

export const deviceRoutes = (): DeviceRoutes => readDeviceRoutes(readJson(join(ROOT, 'scripts/gate/device-routes.json')));

const deviceProblems = (candidate: Candidate) =>
  requiredPlatforms(changedIn(candidate)).flatMap((platform) => {
    const run = readDeviceRun(readJson(deviceRunPath(candidate.head, platform)));
    if (run !== null && isInvalidated(run)) return [`The ${platform} run of ${candidate.head} was invalidated after it finished: run it again`];
    return deviceRunProblems(run, platform, candidate.head, deviceRoutes());
  });

export const candidateProblems = (candidate: Candidate): string[] => [
  ...(mergesCleanly(candidate) ? [] : [`${candidate.head} conflicts with ${DEFAULT_BRANCH} at ${candidate.base}: merge origin/${DEFAULT_BRANCH}, resolve it, and run the gate on the result`]),
  ...gateProblems(recordedGate(candidate.head), candidate.head, candidateSteps(candidate)),
  ...deviceProblems(candidate),
];

export const viewPull = (pull: number, fields: string): Record<string, unknown> => {
  const answer: unknown = JSON.parse(gh('pr', 'view', String(pull), '--json', fields));
  if (!isRecord(answer)) throw new Error(`gh gave no pull request ${pull}`);
  return answer;
};
