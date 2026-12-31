import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  LOCK_NAME,
  acquireLock,
  isOwnerAlive,
  isProcessAlive,
  processStartTime,
  readLockOwner,
  reclaimStaleLock,
  recordChildPid,
  releaseLock,
  sweepLeftovers,
  tryAcquireLock,
  type LockOwner,
} from './lock';
import { parseProcessTable, treeOf } from './process-tree';

let directory: string;
let lockPath: string;

const owner = (pid: number, token: string): LockOwner => ({
  pid,
  worktree: `/work/${token}`,
  startedAtMs: 0,
  token,
});

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'check-lock-'));
  lockPath = join(directory, LOCK_NAME);
});

afterEach(() => rmSync(directory, { recursive: true, force: true }));

const leftovers = () => readdirSync(directory).filter((name) => name !== LOCK_NAME);

describe('tryAcquireLock', () => {
  it('creates the lock with its owner already recorded', () => {
    expect(tryAcquireLock(lockPath, owner(1, 'a'))).toEqual({ acquired: true });
    expect(readLockOwner(lockPath)).toEqual(owner(1, 'a'));
    expect(leftovers()).toEqual([]);
  });

  it('reports the current owner when the lock is held', () => {
    tryAcquireLock(lockPath, owner(1, 'a'));
    expect(tryAcquireLock(lockPath, owner(2, 'b'))).toEqual({ acquired: false, owner: owner(1, 'a') });
    expect(readLockOwner(lockPath)?.token).toBe('a');
    expect(leftovers()).toEqual([]);
  });
});

describe('readLockOwner', () => {
  it('treats a missing or malformed owner file as unknown', () => {
    expect(readLockOwner(lockPath)).toBeUndefined();
    mkdirSync(lockPath);
    writeFileSync(join(lockPath, 'owner.json'), '{not json');
    expect(readLockOwner(lockPath)).toBeUndefined();
    writeFileSync(join(lockPath, 'owner.json'), JSON.stringify({ pid: -1, token: 'x' }));
    expect(readLockOwner(lockPath)).toBeUndefined();
  });
});

describe('releaseLock', () => {
  it('removes only a lock this owner holds', () => {
    tryAcquireLock(lockPath, owner(1, 'a'));
    releaseLock(lockPath, owner(2, 'b'));
    expect(existsSync(lockPath)).toBe(true);
    releaseLock(lockPath, owner(1, 'a'));
    expect(existsSync(lockPath)).toBe(false);
  });
});

describe('reclaimStaleLock', () => {
  it('removes the stale lock it judged', () => {
    tryAcquireLock(lockPath, owner(1, 'stale'));
    reclaimStaleLock(lockPath, owner(1, 'stale'));
    expect(existsSync(lockPath)).toBe(false);
    expect(leftovers()).toEqual([]);
  });

  it('leaves a lock that was re-acquired after the stale check', () => {
    tryAcquireLock(lockPath, owner(2, 'fresh'));
    reclaimStaleLock(lockPath, owner(1, 'stale'));
    expect(readLockOwner(lockPath)?.token).toBe('fresh');
    expect(leftovers()).toEqual([]);
  });

  it('leaves the lock to a reclaim already in progress', () => {
    tryAcquireLock(lockPath, owner(1, 'stale'));
    mkdirSync(`${lockPath}.reclaim`);
    reclaimStaleLock(lockPath, owner(1, 'stale'));
    expect(readLockOwner(lockPath)?.token).toBe('stale');
  });

  it('clears a reclaim guard left by a reclaimer that died', () => {
    tryAcquireLock(lockPath, owner(1, 'stale'));
    mkdirSync(`${lockPath}.reclaim`);
    reclaimStaleLock(lockPath, owner(1, 'stale'), Date.now() + 60_000);
    expect(existsSync(`${lockPath}.reclaim`)).toBe(false);
    reclaimStaleLock(lockPath, owner(1, 'stale'));
    expect(existsSync(lockPath)).toBe(false);
    expect(leftovers()).toEqual([]);
  });

  it('removes a lock whose owner file is unreadable', () => {
    mkdirSync(lockPath);
    writeFileSync(join(lockPath, 'owner.json'), '{not json');
    reclaimStaleLock(lockPath, undefined);
    expect(existsSync(lockPath)).toBe(false);
  });

  it('does nothing when another waiter already reclaimed the lock', () => {
    reclaimStaleLock(lockPath, owner(1, 'stale'));
    expect(existsSync(lockPath)).toBe(false);
  });
});

describe('recordChildPid', () => {
  it('keeps the lock live while the gate outlives its wrapper', () => {
    tryAcquireLock(lockPath, owner(1, 'a'));
    recordChildPid(lockPath, owner(1, 'a'), 2, 'started');
    const recorded = readLockOwner(lockPath)!;
    expect(recorded.childPid).toBe(2);
    expect(isOwnerAlive(recorded, (pid) => pid === 2)).toBe(true);
    expect(isOwnerAlive(recorded, () => false)).toBe(false);
    expect(leftovers()).toEqual([]);
  });
});

describe('sweepLeftovers', () => {
  it('deletes only old copies left beside the lock', () => {
    const old = join(directory, `${LOCK_NAME}.stale-1-x`);
    const fresh = join(directory, `${LOCK_NAME}.staging-y`);
    const unrelated = join(directory, 'other.stale-z');
    for (const path of [old, fresh, unrelated]) mkdirSync(path);
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60_000);
    utimesSync(old, twoHoursAgo, twoHoursAgo);
    utimesSync(unrelated, twoHoursAgo, twoHoursAgo);
    sweepLeftovers(lockPath);
    expect(readdirSync(directory).sort()).toEqual([`${LOCK_NAME}.staging-y`, 'other.stale-z']);
  });
});

describe('acquireLock', () => {
  it('waits out a briefly unreadable lock, then reclaims one that stays unreadable', async () => {
    mkdirSync(lockPath);
    writeFileSync(join(lockPath, 'owner.json'), '{not json');
    let sleeps = 0;
    await acquireLock(lockPath, owner(2, 'next'), {
      isAlive: () => true,
      report: () => {},
      sleep: async () => {
        sleeps += 1;
      },
    });
    expect(sleeps).toBe(2);
    expect(readLockOwner(lockPath)?.token).toBe('next');
  });

  it('reclaims a lock whose owner has exited', async () => {
    tryAcquireLock(lockPath, owner(1, 'dead'));
    await acquireLock(lockPath, owner(2, 'next'), {
      isAlive: () => false,
      sleep: () => Promise.reject(new Error('should not wait')),
    });
    expect(readLockOwner(lockPath)?.token).toBe('next');
  });

  it('waits for a live owner and reports who holds the lock', async () => {
    tryAcquireLock(lockPath, owner(1, 'busy'));
    const reports: string[] = [];
    let sleeps = 0;
    await acquireLock(lockPath, owner(2, 'next'), {
      isAlive: () => true,
      report: (message) => reports.push(message),
      reportIntervalMs: 0,
      sleep: async () => {
        sleeps += 1;
        if (sleeps === 3) releaseLock(lockPath, owner(1, 'busy'));
      },
    });
    expect(sleeps).toBe(3);
    expect(reports).toHaveLength(3);
    expect(reports[0]).toMatch(/^Waiting for local checks in \/work\/busy \(pid 1, running /);
    expect(readLockOwner(lockPath)?.token).toBe('next');
  });

  it('gives up after the longest wait and leaves the lock with its owner', async () => {
    tryAcquireLock(lockPath, owner(1, 'busy'));
    let nowMs = 0;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => nowMs);
    const acquired = await acquireLock(lockPath, owner(2, 'next'), {
      isAlive: () => true,
      maxWaitMs: 60_000,
      report: () => {},
      sleep: async (ms) => {
        nowMs += ms;
      },
    });
    clock.mockRestore();
    expect(acquired).toBe(false);
    expect(nowMs).toBeGreaterThanOrEqual(60_000);
    expect(readLockOwner(lockPath)?.token).toBe('busy');
  });

  it('takes over a lock from its own worktree whose holder has exited', async () => {
    tryAcquireLock(lockPath, owner(1, 'busy'));
    await acquireLock(lockPath, { ...owner(2, 'next'), worktree: '/work/busy' }, {
      isAlive: () => false,
      sleep: () => Promise.reject(new Error('should not wait')),
    });
    expect(readLockOwner(lockPath)?.token).toBe('next');
  });

  it('serializes concurrent waiters', async () => {
    const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    const holders: string[] = [];
    const waiters = ['a', 'b', 'c'].map(async (token, index) => {
      await acquireLock(lockPath, owner(index + 10, token), {
        isAlive: () => true,
        report: () => {},
        sleep: () => pause(1),
      });
      holders.push(token);
      expect(holders.filter((holder) => holder !== 'done')).toHaveLength(1);
      await pause(5);
      holders.splice(holders.indexOf(token), 1, 'done');
      releaseLock(lockPath, owner(index + 10, token));
    });
    await Promise.all(waiters);
    expect(holders).toEqual(['done', 'done', 'done']);
  });
});

describe('process tree', () => {
  it('lists a process and all its descendants once, ignoring junk rows', () => {
    const table = parseProcessTable(['  10     1', '  11    10', '  12    11', '  13    10', '  20     1', 'junk', ''].join('\n'));
    expect(treeOf(10, table)).toEqual([10, 11, 13, 12]);
    expect(treeOf(99, table)).toEqual([99]);
  });

  it('stops at a cycle', () => {
    expect(treeOf(1, parseProcessTable('1 2\n2 1'))).toEqual([1, 2]);
  });
});

describe('isProcessAlive', () => {
  it('recognizes this process and rejects an exited one', () => {
    expect(isProcessAlive(process.pid)).toBe(true);
    const exited = spawnSync('true');
    expect(isProcessAlive(exited.pid!)).toBe(false);
  });

  it('rejects a process that reused the owner ID', () => {
    const startedAt = processStartTime(process.pid);
    expect(typeof startedAt).toBe('string');
    expect(isProcessAlive(process.pid, startedAt)).toBe(true);
    expect(isProcessAlive(process.pid, 'Thu Jan  1 00:00:00 1970')).toBe(false);
  });
});

describe('check-lock command', () => {
  it('runs the command, passes its exit code through, and releases the lock', () => {
    const script = join(__dirname, '..', 'check-lock.ts');
    const result = spawnSync('bun', [script, 'sh', '-c', 'test -d "$MEETCAL_CHECK_LOCK_PATH" && exit 7'], {
      env: { ...process.env, MEETCAL_CHECK_LOCK_PATH: lockPath },
    });
    expect(result.status).toBe(7);
    expect(existsSync(lockPath)).toBe(false);
  });

  const command = [join(__dirname, '..', 'check-lock.ts'), 'bun', 'scripts/verify.ts'];
  const deadPid = () => spawnSync('true').pid;
  const nextPath = () => `${lockPath}.next`;
  const leftovers = () => readdirSync(directory).filter((name) => name.includes('.next'));

  const fakeStationEnv = ({ help = '--elsewhere', elsewhere = 'exit 75', here = 'exit 3' }) => {
    const bin = join(directory, 'bin');
    mkdirSync(bin);
    writeFileSync(
      join(bin, 'agent-station'),
      [
        '#!/bin/sh',
        'phase() { echo "$1" "$([ -e "$LOCK.next" ] && echo 1 || echo 0)" >> "$LOG"; }',
        `if [ "$2" = --help ]; then echo "${help}"; ${help ? '' : 'rm -rf "$LOCK";'} exit 0; fi`,
        `if [ "$2" = --elsewhere ]; then phase elsewhere; ${elsewhere}; fi`,
        `phase here; ${here}`,
      ].join('\n'),
      { mode: 0o755 },
    );
    return { ...process.env, MEETCAL_CHECK_LOCAL_WAIT_MS: undefined, CI: '', AGENT_LEASE_DIR: '', ATLAS_CHECK_LOCK_TOKEN: '', LOCK: lockPath, LOG: join(directory, 'log'), MEETCAL_CHECK_LOCK_PATH: lockPath, PATH: `${bin}:${process.env.PATH}` };
  };
  const phases = () => readFileSync(join(directory, 'log'), 'utf8').trim().split('\n');
  const free = 'rm -rf "$LOCK"';

  it.each([
    { name: 'runs on another host while a live check holds the lock, and keeps that result', options: { elsewhere: 'exit 5' }, holderPid: () => process.pid, status: 5, ran: ['elsewhere 0'] },
    { name: 'waits for the lock when no other host has room', options: { elsewhere: `${free}; exit 75` }, holderPid: () => process.pid, status: 3, ran: ['elsewhere 0', 'here 0'] },
    { name: 'waits for the lock when Station cannot move checks', options: { help: '' }, holderPid: () => process.pid, status: 3, ran: ['here 0'] },
    { name: 'runs here when the lock belongs to a finished check', options: { elsewhere: 'exit 5' }, holderPid: deadPid, status: 3, ran: ['here 0'] },
  ])('$name', ({ options, holderPid, status, ran }) => {
    const env = { ...fakeStationEnv(options), MEETCAL_CHECK_LOCAL_WAIT_MS: '0' };
    expect(tryAcquireLock(lockPath, owner(holderPid(), 'holder')).acquired).toBe(true);
    expect(spawnSync('bun', command, { env }).status).toBe(status);
    expect(phases()).toEqual(ran);
    expect(leftovers()).toEqual([]);
  });

  it('moves at once when another check already waits, without passing on its own settings', () => {
    const env = fakeStationEnv({ elsewhere: 'exit "${MEETCAL_CHECK_LOCK_PATH:+9}5"' });
    tryAcquireLock(lockPath, owner(process.pid, 'holder'));
    tryAcquireLock(nextPath(), owner(process.pid, 'next in line'));
    expect(spawnSync('bun', command, { env, timeout: 20_000 }).status).toBe(5);
    expect(phases()).toEqual(['elsewhere 1']);
  });

  it('takes the next place over from a check that died waiting', () => {
    const env = { ...fakeStationEnv({ elsewhere: 'exit 5', here: 'exit 3' }), MEETCAL_CHECK_LOCAL_WAIT_MS: '1500' };
    tryAcquireLock(lockPath, owner(process.pid, 'holder'));
    tryAcquireLock(nextPath(), owner(deadPid(), 'died waiting'));
    const startedMs = Date.now();
    expect(spawnSync('bun', command, { env, timeout: 20_000 }).status).toBe(5);
    expect(Date.now() - startedMs).toBeGreaterThanOrEqual(1500);
    expect(leftovers()).toEqual([]);
  });

  it('runs here when the lock is free, even while another check holds the next place', () => {
    const env = fakeStationEnv({ elsewhere: 'exit 5', here: 'exit 3' });
    tryAcquireLock(nextPath(), owner(process.pid, 'about to run'));
    expect(spawnSync('bun', command, { env, timeout: 20_000 }).status).toBe(3);
    expect(readLockOwner(nextPath())?.token).toBe('about to run');
  });

  it('repairs an unreadable next place even when it may not wait', async () => {
    mkdirSync(nextPath());
    writeFileSync(join(nextPath(), 'owner.json'), '');
    const taken = await acquireLock(nextPath(), owner(process.pid, 'next in line'), { maxWaitMs: 0, report: () => {}, sleep: async () => {} });
    expect(taken).toBe(true);
    expect(readLockOwner(nextPath())?.token).toBe('next in line');
  });

  const waitUntil = async (ready: () => boolean) => {
    for (let tries = 0; !ready() && tries < 400; tries += 1) await new Promise((resolve) => setTimeout(resolve, 25));
    expect(ready()).toBe(true);
  };
  const logged = () => (existsSync(join(directory, 'log')) ? phases().length : 0);

  it.each([
    { phase: 'its first wait', options: {}, waitMs: '60000', ready: () => existsSync(nextPath()) },
    { phase: 'the call to another host', options: { elsewhere: 'exec sleep 30' }, waitMs: '0', ready: () => logged() === 1 },
    { phase: 'its second wait', options: {}, waitMs: '0', ready: () => logged() === 1 && existsSync(nextPath()) },
  ])('stops when cancelled during $phase and leaves no mark', async ({ options, waitMs, ready }) => {
    const env = { ...fakeStationEnv(options), MEETCAL_CHECK_LOCAL_WAIT_MS: waitMs };
    tryAcquireLock(lockPath, owner(process.pid, 'holder'));
    const child = spawn('bun', command, { env, stdio: 'ignore' });
    const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
    await waitUntil(ready);
    child.kill('SIGTERM');
    expect(await exited).toBe(143);
    expect(leftovers()).toEqual([]);
    expect(readLockOwner(lockPath)?.token).toBe('holder');
  });

  it('takes the next place once it frees up when a refused check has to wait here', async () => {
    const env = { ...fakeStationEnv({}), MEETCAL_CHECK_LOCAL_WAIT_MS: '0' };
    const other = owner(process.pid, 'next in line');
    tryAcquireLock(lockPath, owner(process.pid, 'holder'));
    tryAcquireLock(nextPath(), other);
    const child = spawn('bun', command, { env, stdio: 'ignore' });
    const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
    await waitUntil(() => logged() === 1);
    releaseLock(nextPath(), other);
    await waitUntil(() => readLockOwner(nextPath())?.pid === child.pid);
    releaseLock(lockPath, owner(process.pid, 'holder'));
    expect(await exited).toBe(3);
    expect(leftovers()).toEqual([]);
  }, 20_000);

  it('stops when cancelled just as the other host refuses', () => {
    const env = { ...fakeStationEnv({ elsewhere: 'kill -TERM $PPID; exit 75' }), MEETCAL_CHECK_LOCAL_WAIT_MS: '0' };
    tryAcquireLock(lockPath, owner(process.pid, 'holder'));
    expect(spawnSync('bun', command, { env, timeout: 20_000, killSignal: 'SIGKILL' }).status).toBe(143);
    expect(phases()).toEqual(['elsewhere 0']);
  });
});
