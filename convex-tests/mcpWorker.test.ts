/** @jest-environment node */
import { createHash } from 'node:crypto';
import { chmod, rm, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { deferred } from '@/test-support/async';
import { runHandler } from '../convex/lib/effects';
import * as mcpWorker from '../convex/mcpWorker';
import { WORKER_DOWNLOAD_TIMEOUT_MS, type WorkerSource } from '../convex/mcpWorker';

const installedWorkerPath = (source: WorkerSource) => runHandler(mcpWorker.installedWorkerPath(source));

const ELF_MACHINE: Readonly<Record<string, number>> = { arm64: 183, x64: 62 };

function executable(machine = ELF_MACHINE[process.arch] ?? 0, marker = 1): Uint8Array {
  const bytes = new Uint8Array(64);
  new DataView(bytes.buffer).setUint16(18, machine, true);
  bytes[40] = marker;
  return bytes;
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function source(id: string, bytes: Uint8Array, digest = sha256(bytes)) {
  const read = jest.fn(async () => bytes);
  const worker: WorkerSource = { id, sha256: digest, read };
  return { worker, read };
}

const paths = new Set<string>();

async function install(worker: WorkerSource): Promise<string> {
  const path = await installedWorkerPath(worker);
  paths.add(path);
  return path;
}

afterAll(async () => {
  await Promise.all([...paths].map((path) => rm(dirname(path), { recursive: true, force: true })));
});

test('a warm worker downloads and verifies the executable once, then runs the kept copy', async () => {
  const { worker, read } = source('warm', executable());
  const first = await install(worker);
  const second = await install(worker);
  expect(second).toBe(first);
  expect(read).toHaveBeenCalledTimes(1);
  expect((await stat(first)).mode & 0o777).toBe(0o500);
});

test('calls that arrive together share one download', async () => {
  const { worker, read } = source('together', executable());
  const [a, b, c] = await Promise.all([install(worker), install(worker), install(worker)]);
  expect(new Set([a, b, c]).size).toBe(1);
  expect(read).toHaveBeenCalledTimes(1);
});

test('a kept copy that changed on disk is replaced by a freshly verified download', async () => {
  const { worker, read } = source('tampered', executable());
  const kept = await install(worker);
  await chmod(kept, 0o700);
  await writeFile(kept, executable(undefined, 2));
  const replaced = await install(worker);
  expect(replaced).not.toBe(kept);
  expect(read).toHaveBeenCalledTimes(2);
  await expect(stat(kept)).rejects.toThrow();
});

test('a kept copy that disappeared is downloaded again', async () => {
  const { worker, read } = source('removed', executable());
  const kept = await install(worker);
  await rm(dirname(kept), { recursive: true, force: true });
  await install(worker);
  expect(read).toHaveBeenCalledTimes(2);
});

test('calls that find the kept copy gone at the same time share one download', async () => {
  const { worker, read } = source('gone-together', executable());
  const kept = await install(worker);
  await rm(dirname(kept), { recursive: true, force: true });
  const [a, b, c] = await Promise.all([install(worker), install(worker), install(worker)]);
  expect(new Set([a, b, c]).size).toBe(1);
  expect(read).toHaveBeenCalledTimes(2);
  expect((await stat(a)).isFile()).toBe(true);
});

test('a new worker file replaces the kept copy', async () => {
  const before = source('before', executable());
  const kept = await install(before.worker);
  const next = executable(undefined, 3);
  const after = source('after', next);
  expect(await install(after.worker)).not.toBe(kept);
  await expect(stat(kept)).rejects.toThrow();
  const pinned = source('after', next, sha256(next));
  await install(pinned.worker);
  expect(pinned.read).not.toHaveBeenCalled();
});

test('a call still checking the kept copy is not handed it once a newer worker has replaced it', async () => {
  const kept = source('kept-while-replaced', executable(undefined, 7));
  await install(kept.worker);
  const newer = source('replaces-kept', executable(undefined, 8));
  let removedWhenAnswered = true;
  await Promise.all([install(kept.worker).then(async (path) => { removedWhenAnswered = await stat(path).then(() => false, () => true); }), install(newer.worker)]);
  expect(removedWhenAnswered).toBe(false);
  expect(kept.read).toHaveBeenCalledTimes(2);
});

test('a new checksum for the same worker file downloads it again and refuses bytes that no longer match', async () => {
  const bytes = executable(undefined, 4);
  const pinned = source('rotated', bytes);
  const kept = await install(pinned.worker);
  const rotated = source('rotated', bytes, sha256(executable(undefined, 5)));
  await expect(installedWorkerPath(rotated.worker)).rejects.toThrow('MCP worker checksum mismatch');
  expect(rotated.read).toHaveBeenCalledTimes(1);
  await expect(stat(kept)).rejects.toThrow();
});

test('calls waiting on a download that fails get its error without downloading again', async () => {
  const wrong = source('failing-together', executable(), '0'.repeat(64));
  const answers = await Promise.allSettled([1, 2, 3].map(() => installedWorkerPath(wrong.worker)));
  expect(answers.map((answer) => answer.status)).toEqual(['rejected', 'rejected', 'rejected']);
  expect(wrong.read).toHaveBeenCalledTimes(1);
});

test('a call for a new checksum does not take the error of a failing download for the old one', async () => {
  const bytes = executable(undefined, 6);
  const stale = source('rotating', bytes, '0'.repeat(64));
  const fresh = source('rotating', bytes);
  const [old, next] = await Promise.allSettled([installedWorkerPath(stale.worker), install(fresh.worker)]);
  expect(old.status).toBe('rejected');
  expect(next.status).toBe('fulfilled');
  expect(fresh.read).toHaveBeenCalledTimes(1);
});

test('a checksum mismatch is refused and the next call downloads again', async () => {
  const bytes = executable();
  const wrong = source('mismatch', bytes, '0'.repeat(64));
  await expect(installedWorkerPath(wrong.worker)).rejects.toThrow('MCP worker checksum mismatch');
  const right = source('mismatch', bytes);
  await install(right.worker);
  expect(right.read).toHaveBeenCalledTimes(1);
});

test('a missing file or a build for another architecture is refused', async () => {
  const missing: WorkerSource = { id: 'missing', sha256: '', read: async () => null };
  await expect(installedWorkerPath(missing)).rejects.toThrow('MCP worker unavailable');
  const other = executable(process.arch === 'arm64' ? 62 : 183);
  await expect(installedWorkerPath(source('other-arch', other).worker)).rejects.toThrow(`Build the worker for Linux ${process.arch}`);
});

test('a download that never finishes gives up, and the next call downloads again', async () => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  try {
    const started = deferred();
    const stalled = deferred<Uint8Array | null>();
    const read = () => {
      started.resolve();
      return stalled.promise;
    };
    let outcome = 'pending';
    installedWorkerPath({ id: 'stalled', sha256: sha256(executable()), read }).then(
      () => (outcome = 'installed'),
      (error: unknown) => (outcome = String(error)),
    );
    await started.promise;
    await jest.advanceTimersByTimeAsync(WORKER_DOWNLOAD_TIMEOUT_MS);
    expect(outcome).toBe('Error: MCP worker download timed out');
  } finally {
    jest.useRealTimers();
  }
  const retry = source('stalled', executable());
  await install(retry.worker);
  expect(retry.read).toHaveBeenCalledTimes(1);
});
