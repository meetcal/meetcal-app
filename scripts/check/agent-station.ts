import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename, delimiter, join } from 'node:path';

const installedStation = () =>
  process.env.PATH?.split(delimiter).filter(Boolean).map((dir) => join(dir, 'agent-station')).find((path) => existsSync(path)) ?? null;

type StationProfile = 'quick' | 'test' | 'typecheck' | 'build';

export const checkProfile = (command: readonly string[]): StationProfile => {
  if (command.some((arg) => /^scripts\/(?:verify|check|check-bundle|mutation\/run)\.ts$/.test(arg))) return 'build';
  if (command.some((arg) => arg.includes('typecheck'))) return 'typecheck';
  if (command.some((arg) => /(?:^lint$|^oxlint$|^fmt$|run-comment-check\.ts$)/.test(arg))) return 'quick';
  return 'test';
};

const budgetJest = (command: string[], cpus: number) => {
  const jest = command[0] === 'bunx' && command[1] === 'jest';
  const suite = command[0] === 'bun' && command[1] === 'run' && ['test:ci', 'test:coverage'].includes(command[2] ?? '');
  if ((!jest && !suite) || command.some((arg) => /^(?:--maxWorkers|--runInBand|-w$|-i$)/.test(arg))) return command;
  return [...command, `--maxWorkers=${cpus}`];
};

export const stationCommand = (
  command: string[],
  env: Record<string, string | undefined> = process.env,
  locate: () => string | null = installedStation,
): string[] => {
  if (!command.length || env.CI || (command[1] === 'scripts/check.ts' && command.includes('--plan'))) return command;
  if (env.AGENT_LEASE_DIR || env.ATLAS_CHECK_LOCK_TOKEN) {
    return budgetJest(command, verificationConcurrency(env, 1));
  }
  const binary = locate();
  return binary ? [binary, 'run', '--profile', checkProfile(command), '--name', 'meetcal', '--', ...budgetJest(command, 1)] : command;
};

export const REFUSED_ELSEWHERE_EXIT_CODE = 75;

const stationMovesChecks = (binary: string) => {
  const help = spawnSync(binary, ['run', '--help'], { encoding: 'utf8' });
  return help.status === 0 && help.stdout.includes('--elsewhere');
};

export const elsewhereCommand = (station: readonly string[], movesChecks: (binary: string) => boolean = stationMovesChecks): string[] | null => {
  const [binary, run, ...options] = station;
  if (binary === undefined || basename(binary) !== 'agent-station' || run !== 'run' || !movesChecks(binary)) return null;
  return [binary, run, '--elsewhere', ...options];
};

export const verificationConcurrency = (env: Record<string, string | undefined>, fallback = 3) => {
  const cpus = Number(env.AGENT_STATION_CPUS ?? env.ATLAS_STEP_CPUS);
  return Number.isSafeInteger(cpus) && cpus > 0 ? Math.min(cpus, 3) : fallback;
};
