'use node';

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { v } from 'convex/values';
import { internal } from './_generated/api';
import { internalAction } from './_generated/server';
import type { ReportAnswer } from './lib/mcp';

const MAX_OUTPUT_BYTES = 2_000_000;
const REPORT_TIMEOUT_MS = 120_000;
const MAX_EXECUTABLE_BYTES = 24_000_000;
const ELF_MACHINE_BY_ARCH: Readonly<Record<string, number>> = { arm64: 183, x64: 62 };

function execute(path: string, input: string, deployment: string): Promise<ReportAnswer> {
  return new Promise((resolve) => {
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
}

export type WorkerSource = { id: string; sha256: string; read: () => Promise<Uint8Array | null> };

type Installation = { id: string; sha256: string; path: Promise<string> };

function sha256Of(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

async function verifiedOnDisk(path: string, sha256: string): Promise<boolean> {
  try {
    return sha256Of(await readFile(path)) === sha256;
  } catch {
    return false;
  }
}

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

async function install(previousPath: string | null, source: WorkerSource): Promise<string> {
  if (previousPath) await rm(dirname(previousPath), { recursive: true, force: true });
  const bytes = verifiedExecutable(await source.read(), source.sha256);
  const dir = await mkdtemp(join(tmpdir(), 'meetcal-'));
  const path = join(dir, 'report');
  await writeFile(path, bytes, { mode: 0o500, flag: 'wx' });
  return path;
}

let current: Installation | null = null;

function startInstall(previousPath: string | null, source: WorkerSource): Promise<string> {
  const installation: Installation = { id: source.id, sha256: source.sha256, path: install(previousPath, source) };
  current = installation;
  installation.path.catch(() => {
    if (current === installation) current = null;
  });
  return installation.path;
}

export async function installedWorkerPath(source: WorkerSource): Promise<string> {
  const seen = current;
  if (seen === null) return startInstall(null, source);
  const outcome = await seen.path.then(
    (path) => ({ path }),
    (error: unknown) => ({ error }),
  );
  if ('error' in outcome) {
    if (installs(seen, source)) throw outcome.error;
    return installedWorkerPath(source);
  }
  const usable = installs(seen, source) && (await verifiedOnDisk(outcome.path, source.sha256));
  if (current !== seen) return installedWorkerPath(source);
  return usable ? outcome.path : startInstall(outcome.path, source);
}

export const run = internalAction({
  args: { userId: v.string(), call: v.string() },
  returns: v.object({ ok: v.boolean(), text: v.string(), warning: v.optional(v.string()) }),
  handler: async (ctx, { userId, call }): Promise<ReportAnswer> => {
    const access = await ctx.runQuery(internal.mcpAccess.worker, { userId });
    if (!access) return { ok: false, text: 'Account unavailable' };
    const deployment = process.env.CONVEX_CLOUD_URL;
    if (!deployment) throw new Error('MCP worker unavailable');
    const path = await installedWorkerPath({
      id: access.file,
      sha256: process.env.MCP_WORKER_SHA256 ?? '',
      read: async () => {
        const file = await ctx.storage.get(access.file);
        return file && file.size <= MAX_EXECUTABLE_BYTES ? new Uint8Array(await file.arrayBuffer()) : null;
      },
    });
    const request: unknown = JSON.parse(call);
    const result = await execute(path, JSON.stringify({ request, pass: access.pass }), deployment);
    if (access.pass && (result.text.includes(access.pass) || result.warning?.includes(access.pass))) throw new Error('Invalid report');
    return result;
  },
});
