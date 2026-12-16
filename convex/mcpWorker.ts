'use node';

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { v } from 'convex/values';
import { internal } from './_generated/api';
import { internalAction } from './_generated/server';
import type { ReportAnswer } from './lib/mcp';

const MAX_OUTPUT_BYTES = 2_000_000;
const REPORT_TIMEOUT_MS = 120_000;
const MAX_EXECUTABLE_BYTES = 24_000_000;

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

export const run = internalAction({
  args: { userId: v.string(), call: v.string() },
  returns: v.object({ ok: v.boolean(), text: v.string(), warning: v.optional(v.string()) }),
  handler: async (ctx, { userId, call }): Promise<ReportAnswer> => {
    const access = await ctx.runQuery(internal.mcpAccess.worker, { userId });
    if (!access) return { ok: false, text: 'Account unavailable' };
    const deployment = process.env.CONVEX_CLOUD_URL;
    const file = await ctx.storage.get(access.file);
    if (!deployment || !file || file.size > MAX_EXECUTABLE_BYTES) throw new Error('MCP worker unavailable');
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (createHash('sha256').update(bytes).digest('hex') !== process.env.MCP_WORKER_SHA256) throw new Error('MCP worker checksum mismatch');
    const machine = new DataView(bytes.buffer).getUint16(18, true);
    if ((process.arch === 'arm64' && machine !== 183) || (process.arch === 'x64' && machine !== 62)) {
      throw new Error(`Build the worker for Linux ${process.arch}`);
    }
    const dir = await mkdtemp(join(tmpdir(), 'meetcal-'));
    try {
      const path = join(dir, 'report');
      await writeFile(path, bytes, { mode: 0o700, flag: 'wx' });
      const request: unknown = JSON.parse(call);
      const result = await execute(path, JSON.stringify({ request, pass: access.pass }), deployment);
      if (access.pass && (result.text.includes(access.pass) || result.warning?.includes(access.pass))) throw new Error('Invalid report');
      return result;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
});
