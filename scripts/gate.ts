import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';

import { errorMessage } from '../convex/lib/errors';
import { exitStatusOf, NOT_STARTED_EXIT_CODE } from './check/exit-status';
import { runSteps } from './check/run-steps';
import { deviceRunProblems, isDevicePlatform, readDeviceRun, type DeviceRun } from './gate/devices';
import { commandLine, passedChecks, withoutCheck } from './gate/evidence';
import { mergePull } from './gate/merge';
import { candidateProblems, candidateSteps, checkedOutHead, currentCandidate, DEFAULT_BRANCH, deviceRoutes, deviceRunPath, invalidateDeviceRun, isInvalidated, readJson, recordedGate, ROOT, saveDeviceRun, saveGateRecord } from './gate/repository';

const USAGE = `Usage: bun scripts/gate.ts run
       bun scripts/gate.ts status
       bun scripts/gate.ts invalidate <check name>|android|ios
       bun scripts/gate.ts device --platform ios|android --host <host> --device <name> [--local-hosts-unavailable <reason>] -- <command>
       bun scripts/gate.ts accept <device run file>
       bun scripts/gate.ts merge <pull request number>`;

const status = (): number => {
  const candidate = currentCandidate();
  const problems = candidateProblems(candidate);
  for (const problem of problems) console.error(`[gate] Blocked: ${problem}`);
  if (problems.length > 0) return 1;
  console.log(`[gate] Passed: ${candidate.head} merges cleanly into ${DEFAULT_BRANCH} at ${candidate.base}`);
  return 0;
};

const run = async (): Promise<number> => {
  const candidate = currentCandidate();
  const required = candidateSteps(candidate);
  const passedHere = () => passedChecks(recordedGate(candidate.head), candidate.head, required);
  const passed = passedHere();
  if (passed.length > 0) console.log(`[gate] Already passed on ${candidate.head}: ${passed.map(({ name }) => name).join(', ')}`);
  const results = await runSteps(required.filter((step) => !passed.some(({ name }) => name === step.name)));
  const head = checkedOutHead();
  if (head !== candidate.head) throw new Error(`HEAD moved from ${candidate.head} to ${head} while the gate ran`);
  const checks = results.map(({ step, status: exitStatus, seconds }) => ({ name: step.name, command: commandLine(step), status: exitStatus, seconds }));
  const stillPassed = passedHere().filter((check) => passed.some(({ name }) => name === check.name));
  saveGateRecord({ head, checks: [...stillPassed, ...checks], finishedAt: new Date().toISOString() });
  for (const check of checks) console.log(`[gate] ${check.status === 0 ? 'passed' : 'failed'} ${check.name} (${check.seconds}s)`);
  return status();
};

const invalidate = (name: string): number => {
  const head = checkedOutHead();
  if (isDevicePlatform(name)) {
    invalidateDeviceRun(head, name);
  } else {
    const record = recordedGate(head);
    if (record === null) throw new Error(`No gate run is recorded for ${head}`);
    saveGateRecord(withoutCheck(record, name));
  }
  console.log(`[gate] ${name} has to pass again on ${head}`);
  return 0;
};

const device = (args: string[]): number => {
  const separator = args.indexOf('--');
  const [program, ...programArgs] = separator < 0 ? [] : args.slice(separator + 1);
  const { values } = parseArgs({
    args: separator < 0 ? args : args.slice(0, separator),
    options: { platform: { type: 'string' }, host: { type: 'string' }, device: { type: 'string' }, 'local-hosts-unavailable': { type: 'string' } },
  });
  const { platform, host, device: name } = values;
  if (!isDevicePlatform(platform) || !host || !name || program === undefined) throw new Error(USAGE);
  if (platform === 'ios' && process.platform !== 'darwin') throw new Error('An iOS device run needs macOS');
  const head = checkedOutHead();
  const outcome = spawnSync(program, programArgs, { cwd: ROOT, stdio: 'inherit' });
  const after = checkedOutHead();
  if (after !== head) throw new Error(`HEAD moved from ${head} to ${after} while the device ran`);
  const deviceRun: DeviceRun = {
    platform,
    host,
    device: name,
    head,
    command: [program, ...programArgs].join(' '),
    status: outcome.error ? NOT_STARTED_EXIT_CODE : exitStatusOf(outcome.status, outcome.signal),
    finishedAt: new Date().toISOString(),
    localHostsUnavailable: values['local-hosts-unavailable'] ?? null,
  };
  saveDeviceRun(deviceRun);
  const problems = deviceRunProblems(deviceRun, platform, head, deviceRoutes());
  for (const problem of problems) console.error(`[gate] ${problem}`);
  console.log(`[gate] Device run written to ${deviceRunPath(head, platform)}`);
  return problems.length > 0 ? 1 : 0;
};

const accept = (path: string): number => {
  const head = checkedOutHead();
  const deviceRun = readDeviceRun(readJson(path));
  if (deviceRun === null) throw new Error(`${path} does not hold a device run`);
  const problems = deviceRunProblems(deviceRun, deviceRun.platform, head, deviceRoutes());
  if (problems.length > 0) throw new Error(problems.join('\n'));
  if (isInvalidated(deviceRun)) throw new Error(`The ${deviceRun.platform} run of ${head} was invalidated after it finished: run it again`);
  saveDeviceRun(deviceRun);
  console.log(`[gate] Accepted the ${deviceRun.platform} run of ${head} on ${deviceRun.device} (${deviceRun.host})`);
  return 0;
};

const pullNumber = (text: string): number => {
  if (!/^[1-9]\d*$/.test(text)) throw new Error(USAGE);
  return Number(text);
};

const main = async (): Promise<number> => {
  const [command, ...args] = process.argv.slice(2);
  const [only, ...rest] = args;
  if (command === 'run' && only === undefined) return run();
  if (command === 'status' && only === undefined) return status();
  if (command === 'invalidate' && only !== undefined && rest.length === 0) return invalidate(only);
  if (command === 'device') return device(args);
  if (command === 'accept' && only !== undefined && rest.length === 0) return accept(only);
  if (command === 'merge' && only !== undefined && rest.length === 0) return mergePull(pullNumber(only));
  throw new Error(USAGE);
};

main().then(
  (exitCode) => {
    process.exitCode = exitCode;
  },
  (error: unknown) => {
    console.error(`[gate] ${errorMessage(error)}`);
    process.exitCode = 1;
  },
);
