/** @jest-environment node */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { run } from '../convex/mcpWorker';
import type { ReportAnswer } from '../convex/lib/mcp';
import { handlerOf } from './support/fakeDb';

jest.mock('node:child_process', () => ({ ...jest.requireActual('node:child_process'), execFile: jest.fn() }));

const executable = new Uint8Array(64);
new DataView(executable.buffer).setUint16(18, process.arch === 'arm64' ? 183 : 62, true);

type Exit = { error?: object; stdout?: string; stderr?: string };
const child = { stdin: { on: jest.fn(), end: jest.fn() }, kill: jest.fn() };
child.stdin.on.mockReturnValue(child.stdin);
const exits = ({ error, stdout = '', stderr = '' }: Exit) =>
  (execFile as unknown as jest.Mock).mockImplementation((_path, _args, _options, done: (error: object | null, stdout: string, stderr: string) => void) => {
    done(error ?? null, stdout, stderr);
    return child;
  });

const context = (access: { file: string; pass: string | null } | null = { file: 'file_1', pass: 'secret-pass' }) => ({
  runQuery: jest.fn(async () => access),
  runMutation: jest.fn(async (): Promise<unknown> => ({ claimed: false, active: false })),
  storage: { get: jest.fn(async (): Promise<Blob | null> => new Blob([executable])) },
});
const report = (ctx = context(), call = '{"name":"search"}') => handlerOf<{ userId: string; call: string }, ReportAnswer>(run)(ctx, { userId: 'user_1', call });

const before = { ...process.env };
beforeEach(() => {
  process.env.CONVEX_CLOUD_URL = 'https://cloud.test';
  process.env.MCP_WORKER_SHA256 = createHash('sha256').update(executable).digest('hex');
  child.stdin.end.mockClear();
});
afterAll(() => { process.env = before; });

test('runs the report with the call and the pass, and passes a warning on', async () => {
  exits({ stdout: '[]', stderr: ' partial \n' });
  await expect(report()).resolves.toEqual({ ok: true, text: '[]', warning: 'partial' });
  expect(child.stdin.end).toHaveBeenCalledWith(JSON.stringify({ request: { name: 'search' }, pass: 'secret-pass' }));
  exits({ stdout: '[]' });
  await expect(report()).resolves.toEqual({ ok: true, text: '[]' });
});

test.each<[string, Exit, string]>([
  ['the report refuses the request', { error: { code: 1 }, stderr: 'No lifter found\n' }, 'No lifter found'],
  ['it takes too long', { error: { signal: 'SIGKILL' } }, 'The report exceeded its time or size limit. Try a smaller request.'],
  ['it prints too much', { error: { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' } }, 'The report exceeded its time or size limit. Try a smaller request.'],
  ['the system is too old for it', { error: { code: 127 }, stderr: 'needs GLIBC_2.38 and GLIBC_2.39' }, `Report worker failure (${process.arch}, 127, GLIBC_2.38, GLIBC_2.39)`],
])('answers with the reason when %s', async (_what, exit, text) => {
  exits(exit);
  await expect(report()).resolves.toEqual({ ok: false, text });
});

test('checks the subscription when a report fails without a pass, and runs it again once that confirms one', async () => {
  const refused = { file: 'file_1', pass: null };
  const refusal = { error: { code: 1 }, stderr: 'A MeetCal subscription is needed' };
  exits(refusal);
  await expect(report(context(refused))).resolves.toEqual({ ok: false, text: 'A MeetCal subscription is needed' });

  const pending = context(refused);
  pending.runMutation.mockRejectedValueOnce(new Error('subscription verification pending'));
  await expect(report(pending)).rejects.toThrow('subscription verification pending');

  const bought = context(refused);
  bought.runMutation.mockImplementationOnce(async () => {
    bought.runQuery.mockResolvedValue({ file: 'file_1', pass: 'secret-pass' });
    exits({ stdout: '[]' });
    return { claimed: false, active: true };
  });
  await expect(report(bought)).resolves.toEqual({ ok: true, text: '[]' });
  expect(child.stdin.end).toHaveBeenLastCalledWith(expect.stringContaining('secret-pass'));
});

test('keeps a report that only left out subscriber data, and never calls an unchecked subscription missing', async () => {
  exits({ stdout: '[]', stderr: 'A MeetCal subscription is needed' });
  const unchecked = context({ file: 'file_1', pass: null });
  unchecked.runMutation.mockRejectedValueOnce(new Error('subscription verification pending'));
  await expect(report(unchecked)).resolves.toEqual({ ok: true, text: '[]', warning: expect.stringContaining('could not check your subscription') });

  await expect(report(context({ file: 'file_1', pass: null }))).resolves.toMatchObject({ warning: 'A MeetCal subscription is needed' });

  const bought = context({ file: 'file_1', pass: null });
  bought.runMutation.mockImplementationOnce(async () => {
    exits({ stdout: '[1]' });
    return { claimed: false, active: true };
  });
  await expect(report(bought)).resolves.toEqual({ ok: true, text: '[1]' });
});

test('keeps the reason a report failed when it has nothing to do with the subscription', async () => {
  const ctx = context({ file: 'file_1', pass: null });
  exits({ error: { code: 1 }, stderr: 'Unknown weight class' });
  await expect(report(ctx)).resolves.toEqual({ ok: false, text: 'Unknown weight class' });
  expect(ctx.runMutation).not.toHaveBeenCalled();
});

test('answers a public report for a user without a pass without checking the subscription', async () => {
  const ctx = context({ file: 'file_1', pass: null });
  exits({ stdout: '[]' });
  await expect(report(ctx)).resolves.toEqual({ ok: true, text: '[]' });
  expect(ctx.runMutation).not.toHaveBeenCalled();
});

test('answers a deleted account without running anything', async () => {
  const ctx = context(null);
  await expect(report(ctx)).resolves.toEqual({ ok: false, text: 'Account unavailable' });
  expect(ctx.storage.get).not.toHaveBeenCalled();
});

test('never returns a report or a warning that holds the pass', async () => {
  exits({ stdout: 'secret-pass' });
  await expect(report()).rejects.toThrow('Invalid report');
  exits({ stdout: '[]', stderr: 'secret-pass' });
  await expect(report()).rejects.toThrow('Invalid report');
});

test('fails when the deployment is unknown, the call is not JSON or the access check fails', async () => {
  exits({ stdout: '[]' });
  await expect(report(context(), '{')).rejects.toThrow(SyntaxError);
  const down = new Error('database down');
  const ctx = context();
  ctx.runQuery.mockRejectedValueOnce(down);
  await expect(report(ctx)).rejects.toBe(down);
  delete process.env.CONVEX_CLOUD_URL;
  await expect(report()).rejects.toThrow('MCP worker unavailable');
});

test('fails with the original error when the stored worker cannot be read, and tries again on the next call', async () => {
  exits({ stdout: '[]' });
  const ctx = context({ file: 'file_2', pass: null });
  const lost = new Error('storage down');
  ctx.storage.get.mockRejectedValueOnce(lost);
  await expect(report(ctx)).rejects.toBe(lost);
  await expect(report(ctx)).resolves.toEqual({ ok: true, text: '[]' });
});
