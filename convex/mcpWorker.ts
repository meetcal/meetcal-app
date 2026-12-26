'use node';

import * as Data from 'effect/Data';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Result from 'effect/Result';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { v } from 'convex/values';
import { internal } from './_generated/api';
import { internalAction, type ActionCtx } from './_generated/server';
import { attempting, computing, runHandler, type AttemptFailed } from './lib/effects';
import type { ReportAnswer } from './lib/mcp';
import { refreshUser } from './entitlements';

const MAX_OUTPUT_BYTES = 2_000_000;
const REPORT_TIMEOUT_MS = 120_000;
const MAX_EXECUTABLE_BYTES = 24_000_000;
export const WORKER_DOWNLOAD_TIMEOUT_MS = 30_000;
const ELF_MACHINE_BY_ARCH: Readonly<Record<string, number>> = { arm64: 183, x64: 62 };

class WorkerUnavailable extends Data.TaggedError('WorkerUnavailable')<{ message: string }> {
  override readonly name = 'Error';
}

const execute = (path: string, input: string, deployment: string): Effect.Effect<ReportAnswer> =>
  Effect.callback((resume) => {
    const resolve = (answer: ReportAnswer) => resume(Effect.succeed(answer));
    const child = execFile(
      path,
      [],
      {
        timeout: REPORT_TIMEOUT_MS,
        maxBuffer: MAX_OUTPUT_BYTES,
        killSignal: 'SIGKILL',
        env: { NODE_ENV: 'production', MEETCAL_CONVEX_URL: deployment },
      },
      (error, stdout, stderr) => {
        if (!error) {
          const warning = stderr.trim();
          return resolve(warning ? { ok: true, text: stdout, warning } : { ok: true, text: stdout });
        }
        if (error.code === 1 && stderr) return resolve({ ok: false, text: stderr.trim() });
        if (error.signal === 'SIGKILL' || error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
          return resolve({ ok: false, text: 'The report exceeded its time or size limit. Try a smaller request.' });
        }
        const required = stderr.match(/GLIBC_[0-9.]+/g)?.join(', ') ?? '';
        resolve({ ok: false, text: `Report worker failure (${process.arch}, ${error.code ?? error.signal}, ${required})` });
      },
    );
    child.stdin?.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EPIPE') child.kill();
    }).end(input);
  });

export type WorkerSource = { id: string; sha256: string; read: () => Promise<Uint8Array | null> };

type KeptWorker = { path: string; bytes: Uint8Array };

type InstallFailure = AttemptFailed | WorkerUnavailable;

type Installation = { id: string; sha256: string; worker: Deferred.Deferred<KeptWorker, InstallFailure> };

function sha256Of(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

const unchangedOnDisk = (worker: KeptWorker): Effect.Effect<boolean> =>
  attempting(() => readFile(worker.path)).pipe(
    Effect.map((onDisk) => onDisk.equals(worker.bytes)),
    Effect.orElseSucceed(() => false),
  );

function installs(installation: Installation, source: WorkerSource): boolean {
  return installation.id === source.id && installation.sha256 === source.sha256;
}

function verifiedExecutable(bytes: Uint8Array | null, sha256: string): Uint8Array {
  if (!bytes || bytes.byteLength > MAX_EXECUTABLE_BYTES) throw new Error('MCP worker unavailable');
  if (sha256Of(bytes) !== sha256) throw new Error('MCP worker checksum mismatch');
  const machine = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(18, true);
  if (machine !== ELF_MACHINE_BY_ARCH[process.arch]) throw new Error(`Build the worker for Linux ${process.arch}`);
  return bytes;
}

const install = Effect.fnUntraced(function* (previousPath: string | null, source: WorkerSource) {
  if (previousPath) yield* attempting(() => rm(dirname(previousPath), { recursive: true, force: true }));
  const downloaded = yield* attempting(source.read).pipe(
    Effect.timeoutOrElse({ duration: WORKER_DOWNLOAD_TIMEOUT_MS, orElse: () => Effect.fail(new WorkerUnavailable({ message: 'MCP worker download timed out' })) }),
  );
  const bytes = yield* computing(() => verifiedExecutable(downloaded, source.sha256));
  const dir = yield* attempting(() => mkdtemp(join(tmpdir(), 'meetcal-')));
  const path = join(dir, 'report');
  yield* attempting(() => writeFile(path, bytes, { mode: 0o500, flag: 'wx' }));
  return { path, bytes };
});

let current: Installation | null = null;

function claimInstallation(seen: Installation | null, source: WorkerSource): Installation | null {
  if (current !== seen) return null;
  current = { id: source.id, sha256: source.sha256, worker: Deferred.makeUnsafe() };
  return current;
}

const runInstallation = (installation: Installation, previousPath: string | null, source: WorkerSource): Effect.Effect<KeptWorker, InstallFailure> =>
  install(previousPath, source).pipe(
    Effect.onExit((outcome) => {
      if (Exit.isFailure(outcome) && current === installation) current = null;
      return Deferred.done(installation.worker, outcome);
    }),
  );

export const installedWorkerPath = Effect.fnUntraced(function* (source: WorkerSource) {
  for (;;) {
    const seen = current;
    let previousPath: string | null = null;
    if (seen) {
      const kept = yield* Effect.result(Deferred.await(seen.worker));
      if (Result.isFailure(kept)) {
        if (installs(seen, source)) return yield* Effect.fail(kept.failure);
        continue;
      }
      if (installs(seen, source) && (yield* unchangedOnDisk(kept.success)) && current === seen) return kept.success.path;
      previousPath = kept.success.path;
    }
    const installation = claimInstallation(seen, source);
    if (installation) return (yield* runInstallation(installation, previousPath, source)).path;
  }
});

const SUBSCRIPTION_UNCHECKED = 'MeetCal could not check your subscription, so subscriber data is left out. Try again in a moment.';

const SUBSCRIPTION_NEEDED = 'MeetCal subscription is needed';

type ReportCall = { userId: string; call: string };

const reportWithAccess = Effect.fnUntraced(function* (ctx: ActionCtx, { userId, call }: ReportCall) {
  const access = yield* attempting(() => ctx.runQuery(internal.mcpAccess.worker, { userId }));
  if (!access) return { result: { ok: false, text: 'Account unavailable' }, lacksPass: false };
  const deployment = process.env.CONVEX_CLOUD_URL;
  if (!deployment) return yield* new WorkerUnavailable({ message: 'MCP worker unavailable' });
  const path = yield* installedWorkerPath({
    id: access.file,
    sha256: process.env.MCP_WORKER_SHA256 ?? '',
    read: async () => {
      const file = await ctx.storage.get(access.file);
      return file && file.size <= MAX_EXECUTABLE_BYTES ? new Uint8Array(await file.arrayBuffer()) : null;
    },
  });
  const request = yield* computing((): unknown => JSON.parse(call));
  const result = yield* execute(path, JSON.stringify({ request, pass: access.pass }), deployment);
  if (access.pass && (result.text.includes(access.pass) || result.warning?.includes(access.pass))) return yield* new WorkerUnavailable({ message: 'Invalid report' });
  return { result, lacksPass: access.pass === null };
});

const runReport = Effect.fnUntraced(function* (ctx: ActionCtx, args: ReportCall) {
  const { result, lacksPass } = yield* reportWithAccess(ctx, args);
  const mayNeedPass = result.ok ? result.warning !== undefined : result.text.includes(SUBSCRIPTION_NEEDED);
  if (!lacksPass || !mayNeedPass) return result;
  const refreshed = yield* Effect.result(refreshUser(ctx, args.userId));
  if (Result.isSuccess(refreshed)) return refreshed.success.active ? (yield* reportWithAccess(ctx, args)).result : result;
  return result.ok ? { ...result, warning: SUBSCRIPTION_UNCHECKED } : yield* Effect.fail(refreshed.failure);
});

export const run = internalAction({
  args: { userId: v.string(), call: v.string() },
  returns: v.object({ ok: v.boolean(), text: v.string(), warning: v.optional(v.string()) }),
  handler: (ctx, args): Promise<ReportAnswer> => runHandler(runReport(ctx, args)),
});
