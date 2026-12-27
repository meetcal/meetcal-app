import { itemAt } from '@/test-support/checked-access';

import { commandLine, gateProblems, passedChecks, readGateRecord, requiredSteps, withoutCheck, type GateRecord } from './evidence';

const head = 'head-1';
const steps = requiredSteps(['src/utils/time.ts']);
const passed: GateRecord = {
  head,
  finishedAt: '2026-12-27T00:00:00.000Z',
  checks: steps.map((step) => ({ name: step.name, command: commandLine(step), status: 0, seconds: 1 })),
};
const nameAt = (index: number) => itemAt(steps, index).name;

describe('requiredSteps', () => {
  it('asks for every suite, the bundle, the browser tests and the audits, however small the code change', () => {
    const names = requiredSteps(['.github/workflows/ci.yml']).map(({ name }) => name);
    expect(names).toEqual(requiredSteps(['src/app/index.tsx', 'web/src/main.rs']).map(({ name }) => name));
    expect(names).toEqual(
      expect.arrayContaining(['App tests and coverage', 'Convex simulation', 'iOS bundle budget', 'Shared crate tests', 'Browser tests', 'CLI release size', 'Website JavaScript audit']),
    );
  });

  it('asks only for the doc checks when nothing but documentation changed', () => {
    expect(requiredSteps(['AGENTS.md', 'docs/testing.md']).map(({ name }) => name)).toEqual(['Doc references', 'Convex callers']);
  });
});

describe('gateProblems', () => {
  it('passes a run of every required check on the same commit', () => {
    expect(gateProblems(readGateRecord(JSON.parse(JSON.stringify(passed))), head, steps)).toEqual([]);
  });

  it('blocks a commit no run was recorded for, whose record is unreadable, or that is not the one checked', () => {
    expect(gateProblems(null, head, steps)).toEqual(['No gate run is recorded for head-1']);
    expect(readGateRecord({ ...passed, checks: [{ name: 'Browser tests' }] })).toBeNull();
    expect(gateProblems(passed, 'head-2', steps)).toEqual(['The recorded gate run is for head-1, not head-2']);
  });

  it('blocks on each check that failed, never ran, or ran as another command, and keeps only the passes', () => {
    const [appInstall, siteInstall, first, second, , ...rest] = passed.checks;
    if (appInstall === undefined || siteInstall === undefined || first === undefined || second === undefined) throw new Error('The gate has too few checks');
    const record = { ...passed, checks: [appInstall, siteInstall, { ...first, status: 1 }, { ...second, command: 'true' }, ...rest] };
    expect(gateProblems(record, head, steps)).toEqual([`${nameAt(2)} failed (1)`, `${nameAt(3)} has no result`, `${nameAt(4)} has no result`]);
    expect(passedChecks(record, head, steps)).toEqual(rest);
    expect(passedChecks(record, 'head-2', steps)).toEqual([]);
  });

  it('keeps no pass of a check whose build failed or was dropped, and rebuilds for a check that reads the build', () => {
    const kept = (record: GateRecord) => passedChecks(record, head, steps).map(({ name }) => name);
    const site = ['Website release build', 'Website configuration', 'Browser tests'];
    const others = steps.filter(({ installs }) => !installs).map(({ name }) => name).filter((name) => !site.includes(name));
    const failedBuild = { ...passed, checks: passed.checks.map((check) => (check.name === 'Website release build' ? { ...check, status: 1 } : check)) };
    expect(kept(failedBuild)).toEqual(others);
    for (const name of site) expect(kept(withoutCheck(passed, name))).toEqual(others);
  });

  it('installs again on every run, and keeps nothing that ran without a passing install', () => {
    const installs = ['JavaScript install', 'Browser test install'];
    expect(steps.slice(0, 2).map(({ name }) => name)).toEqual(installs);
    expect(passedChecks(passed, head, steps).map(({ name }) => name)).toEqual(steps.slice(2).map(({ name }) => name));
    for (const name of installs) expect(passedChecks({ ...passed, checks: passed.checks.map((check) => (check.name === name ? { ...check, status: 1 } : check)) }, head, steps)).toEqual([]);
  });

  it('blocks on a check that was invalidated after it passed, and on no other', () => {
    expect(gateProblems(withoutCheck(passed, 'Browser tests'), head, steps)).toEqual(['Browser tests has no result']);
    expect(() => withoutCheck(passed, 'Browser test')).toThrow('Browser test is not recorded');
  });
});
