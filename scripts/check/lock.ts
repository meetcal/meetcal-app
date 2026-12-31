import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';

export type LockOwner = {
  pid: number;
  worktree: string;
  startedAtMs: number;
  token: string;
  pidStartedAt?: string;
  childPid?: number;
  childStartedAt?: string;
};

type AcquireAttempt = { acquired: true } | { acquired: false; owner: LockOwner | undefined };

export const LOCK_NAME = 'meetcal-check.lock';
const OWNER_FILE = 'owner.json';
const POLL_INTERVAL_MS = 2_000;
const REPORT_INTERVAL_MS = 30_000;
const ABANDONED_GUARD_MS = 10_000;
const CORRUPT_LOCK_POLLS = 3;
const LEFTOVER_MAX_AGE_MS = 60 * 60_000;

const isErrorCode = (error: unknown, codes: string[]) =>
  typeof error === 'object' && error !== null && 'code' in error && codes.includes(String(error.code));

const isLockOwner = (value: unknown): value is LockOwner => {
  if (typeof value !== 'object' || value === null) return false;
  const owner = value as Record<string, unknown>;
  return (
    Number.isSafeInteger(owner.pid) &&
    (owner.pid as number) > 0 &&
    typeof owner.worktree === 'string' &&
    Number.isFinite(owner.startedAtMs) &&
    typeof owner.token === 'string' &&
    owner.token.length > 0 &&
    (owner.childPid === undefined || (Number.isSafeInteger(owner.childPid) && (owner.childPid as number) > 0)) &&
    (owner.pidStartedAt === undefined || typeof owner.pidStartedAt === 'string') &&
    (owner.childStartedAt === undefined || typeof owner.childStartedAt === 'string')
  );
};

export const readLockOwner = (lockPath: string): LockOwner | undefined => {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(lockPath, OWNER_FILE), 'utf8'));
    return isLockOwner(parsed) ? parsed : undefined;
  } catch (error) {
    if (isErrorCode(error, ['ENOENT', 'ENOTDIR']) || (error as { name?: unknown })?.name === 'SyntaxError') return undefined;
    throw error;
  }
};

export const processStartTime = (pid: number): string | undefined => {
  const result = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8' });
  const startedAt = (result.stdout ?? '').trim();
  return result.status === 0 && startedAt !== '' ? startedAt : undefined;
};

export const isProcessAlive = (pid: number, startedAt?: string): boolean => {
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (!isErrorCode(error, ['EPERM'])) return false;
  }
  if (startedAt === undefined) return true;
  const current = processStartTime(pid);
  return current === undefined || current === startedAt;
};

export const isOwnerAlive = (
  owner: LockOwner,
  isAlive: (pid: number, startedAt?: string) => boolean = isProcessAlive,
) =>
  isAlive(owner.pid, owner.pidStartedAt) ||
  (owner.childPid !== undefined && isAlive(owner.childPid, owner.childStartedAt));

export const tryAcquireLock = (lockPath: string, owner: LockOwner): AcquireAttempt => {
  const staging = mkdtempSync(`${lockPath}.staging-`);
  writeFileSync(join(staging, OWNER_FILE), JSON.stringify(owner));
  try {
    renameSync(staging, lockPath);
    return { acquired: true };
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    if (!isErrorCode(error, ['EEXIST', 'ENOTEMPTY'])) throw error;
    return { acquired: false, owner: readLockOwner(lockPath) };
  }
};

const removeAbandonedGuard = (guardPath: string, nowMs: number) => {
  try {
    if (nowMs - statSync(guardPath).mtimeMs > ABANDONED_GUARD_MS) rmSync(guardPath, { recursive: true, force: true });
  } catch (error) {
    if (!isErrorCode(error, ['ENOENT'])) throw error;
  }
};

export const reclaimStaleLock = (lockPath: string, stale: LockOwner | undefined, nowMs = Date.now()): void => {
  const guardPath = `${lockPath}.reclaim`;
  try {
    mkdirSync(guardPath);
  } catch (error) {
    if (!isErrorCode(error, ['EEXIST'])) throw error;
    removeAbandonedGuard(guardPath, nowMs);
    return;
  }
  try {
    if (!existsSync(lockPath)) return;
    if (readLockOwner(lockPath)?.token !== stale?.token) return;
    const aside = `${lockPath}.stale-${process.pid}-${randomUUID()}`;
    renameSync(lockPath, aside);
    rmSync(aside, { recursive: true, force: true });
  } finally {
    rmSync(guardPath, { recursive: true, force: true });
  }
};

export const releaseLock = (lockPath: string, owner: LockOwner): void => {
  if (readLockOwner(lockPath)?.token !== owner.token) return;
  const released = `${lockPath}.released-${randomUUID()}`;
  try {
    renameSync(lockPath, released);
  } catch (error) {
    if (isErrorCode(error, ['ENOENT'])) return;
    throw error;
  }
  rmSync(released, { recursive: true, force: true });
};

export const recordChildPid = (
  lockPath: string,
  owner: LockOwner,
  childPid: number,
  childStartedAt = processStartTime(childPid),
): LockOwner => {
  const updated = { ...owner, childPid, childStartedAt };
  const staging = join(lockPath, `${OWNER_FILE}.${randomUUID()}`);
  writeFileSync(staging, JSON.stringify(updated));
  renameSync(staging, join(lockPath, OWNER_FILE));
  return updated;
};

export const sweepLeftovers = (lockPath: string, nowMs = Date.now()): void => {
  const prefix = `${basename(lockPath)}.`;
  const directory = dirname(lockPath);
  for (const name of readdirSync(directory)) {
    const isLeftover = name.startsWith(prefix) && /^(staging|stale|released)-/.test(name.slice(prefix.length));
    if (!isLeftover) continue;
    const path = join(directory, name);
    try {
      if (nowMs - statSync(path).mtimeMs > LEFTOVER_MAX_AGE_MS) rmSync(path, { recursive: true, force: true });
    } catch (error) {
      if (!isErrorCode(error, ['ENOENT'])) throw error;
    }
  }
};

const readQueuePlace = (path: string): { joinedMs: number; pidStartedAt?: string } | undefined => {
  try {
    return { joinedMs: statSync(path).mtimeMs, pidStartedAt: readFileSync(path, 'utf8') || undefined };
  } catch (error) {
    if (isErrorCode(error, ['ENOENT'])) return undefined;
    throw error;
  }
};

export const joinQueue = (lockPath: string, { pid, pidStartedAt }: Pick<LockOwner, 'pid' | 'pidStartedAt'>, isAlive = isProcessAlive) => {
  const prefix = `${basename(lockPath)}.waiting-`;
  const directory = dirname(lockPath);
  const ownName = `${prefix}${pid}`;
  const ownPath = join(directory, ownName);
  writeFileSync(ownPath, pidStartedAt ?? '');
  const joinedMs = statSync(ownPath).mtimeMs;
  let ahead = 0;
  for (const name of readdirSync(directory)) {
    if (!name.startsWith(prefix) || name === ownName) continue;
    const path = join(directory, name);
    const place = readQueuePlace(path);
    if (!place) continue;
    if (!isAlive(Number(name.slice(prefix.length)), place.pidStartedAt)) rmSync(path, { force: true });
    else if (place.joinedMs <= joinedMs) ahead += 1;
  }
  return { ahead, leave: () => rmSync(ownPath, { force: true }) };
};

const describeOwner = (owner: LockOwner | undefined, nowMs: number) => {
  if (!owner) return 'another checkout';
  const minutes = Math.floor((nowMs - owner.startedAtMs) / 60_000);
  return `${owner.worktree} (pid ${owner.pid}, running ${minutes}m)`;
};

type WaitOptions = {
  maxWaitMs?: number;
  reportIntervalMs?: number;
  report?: (message: string) => void;
  sleep?: (ms: number) => Promise<void>;
  isAlive?: (pid: number, startedAt?: string) => boolean;
};

const sleepFor = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export const acquireLock = async (
  lockPath: string,
  owner: LockOwner,
  {
    maxWaitMs = Number.POSITIVE_INFINITY,
    reportIntervalMs = REPORT_INTERVAL_MS,
    report = (message) => console.error(message),
    sleep = sleepFor,
    isAlive = isProcessAlive,
  }: WaitOptions = {},
): Promise<boolean> => {
  const startedMs = Date.now();
  let lastReportMs = Number.NEGATIVE_INFINITY;
  let unreadablePolls = 0;
  for (;;) {
    const attempt = tryAcquireLock(lockPath, owner);
    if (attempt.acquired) return true;
    unreadablePolls = attempt.owner === undefined ? unreadablePolls + 1 : 0;
    const corrupt = unreadablePolls >= CORRUPT_LOCK_POLLS;
    if (corrupt || (attempt.owner !== undefined && !isOwnerAlive(attempt.owner, isAlive))) {
      reclaimStaleLock(lockPath, attempt.owner);
      unreadablePolls = 0;
      continue;
    }
    const nowMs = Date.now();
    if (nowMs - startedMs >= maxWaitMs) return false;
    if (nowMs - lastReportMs >= reportIntervalMs) {
      report(`Waiting for local checks in ${describeOwner(attempt.owner, nowMs)}`);
      lastReportMs = nowMs;
    }
    await sleep(POLL_INTERVAL_MS);
  }
};

export const defaultLockPath = (): string => {
  if (process.env.MEETCAL_CHECK_LOCK_PATH) return process.env.MEETCAL_CHECK_LOCK_PATH;
  const result = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' });
  const path = (result.stdout ?? '').trim();
  if (result.status !== 0 || path === '') {
    throw new Error('check-lock: run inside a git checkout of this repository');
  }
  return join(path, LOCK_NAME);
};
