import { checkProfile, elsewhereCommand, stationCommand, verificationConcurrency } from './agent-station';

const verify = ['bun', 'scripts/verify.ts'];
const installed = () => '/bin/agent-station';

describe('workstation checks', () => {
  it('budgets verification once without caching it', () => {
    expect(stationCommand(verify, {}, installed)).toEqual([installed(), 'run', '--profile', 'build', '--name', 'meetcal', '--', ...verify]);
    expect(checkProfile(['bun', 'run', 'typecheck:convex'])).toBe('typecheck');
    expect(checkProfile(['bun', 'scripts/comments/run-comment-check.ts'])).toBe('quick');
    expect(checkProfile(['bun', 'scripts/twins/run-twin-check.ts'])).toBe('test');
    expect(checkProfile(['bunx', 'jest'])).toBe('test');
  });

  it('keeps CI, inherited leases, dry runs and unmanaged machines independent', () => {
    for (const env of [{ CI: '1' }, { AGENT_LEASE_DIR: '/tmp/job' }, { ATLAS_CHECK_LOCK_TOKEN: 'held' }]) {
      expect(stationCommand(verify, env, installed)).toEqual(verify);
    }
    expect(stationCommand(verify, {}, () => null)).toEqual(verify);
    const plan = ['bun', 'scripts/check.ts', '--plan'];
    expect(stationCommand(plan, {}, installed)).toEqual(plan);
    expect(stationCommand([...verify, '--plan'], {}, installed)[0]).toBe(installed());
  });

  it('asks another host only through a Station that can move checks', () => {
    const station = stationCommand(verify, {}, installed);
    expect(elsewhereCommand(station, () => true)).toEqual([installed(), 'run', '--elsewhere', '--profile', 'build', '--name', 'meetcal', '--', ...verify]);
    expect(elsewhereCommand(station, () => false)).toBeNull();
    expect(elsewhereCommand(['bun', 'run', 'test:ci'], () => true)).toBeNull();
    expect(elsewhereCommand([], () => true)).toBeNull();
  });

  it('limits full, coverage and fuzz workers in a lease and respects explicit Jest options', () => {
    const env = { AGENT_LEASE_DIR: '/tmp/job', AGENT_STATION_CPUS: '2' };
    for (const cmd of [['bunx', 'jest'], ['bun', 'run', 'test:ci'], ['bun', 'run', 'test:coverage']]) {
      expect(stationCommand(cmd, {}, installed)).toContain('--maxWorkers=1');
      expect(stationCommand(cmd, env, installed)).toContain('--maxWorkers=2');
      expect(stationCommand([...cmd, '--runInBand'], env, installed)).toEqual([...cmd, '--runInBand']);
    }
  });

  it('uses allocated workers up to the existing verification limit', () => {
    expect(verificationConcurrency({})).toBe(3);
    expect(verificationConcurrency({ AGENT_STATION_CPUS: '2' })).toBe(2);
    expect(verificationConcurrency({ ATLAS_STEP_CPUS: '1' })).toBe(1);
    expect(verificationConcurrency({ AGENT_STATION_CPUS: '8' })).toBe(3);
  });
});
