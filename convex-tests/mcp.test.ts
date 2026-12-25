/** @jest-environment node */
import { fakeMutationCtx, handlerOf } from './support/fakeDb';
import { worker } from '../convex/mcpAccess';
import { attempting, runHandler } from '../convex/lib/effects';
import * as protocol from '../convex/lib/mcp';
import { mcp } from '../convex/mcpHttp';
import { isRecord } from '../convex/lib/json';
import { readFromProject } from '@/test-support/project-files';

const answer = (message: unknown, headers: Headers, run: (call: string) => Promise<protocol.ReportAnswer>) =>
  runHandler(protocol.answer(message, headers, (call) => attempting(() => run(call))));

const run = jest.fn(async (_call: string) => ({ ok: true, text: '[{"total":200}]' }));
const message = { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'search', arguments: { name: 'A' } } };
const headers = new Headers();

beforeEach(() => run.mockClear());

test('the website forwards MCP and protected resource discovery to the same deployment', () => {
  const config: unknown = JSON.parse(readFromProject('web', 'vercel.json'));
  if (!isRecord(config)) throw new Error('Expected Vercel configuration');
  for (const source of ['/mcp', '/oauth/register', '/oauth/authorize', '/oauth/token', '/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
    expect(config.rewrites).toContainEqual({ source, destination: 'https://disciplined-hare-790.convex.site' + source });
  }
});

test('initialization, ping and notifications never start a report', async () => {
  const init = await answer({ ...message, method: 'initialize', params: { protocolVersion: '2025-06-18' } }, headers, run);
  expect(init.body).toMatchObject({ id: 7, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} } } });
  expect((await answer({ ...message, method: 'ping' }, headers, run)).status).toBe(200);
  expect(await answer({ jsonrpc: '2.0', method: 'notifications/initialized' }, headers, run)).toEqual({ status: 202, body: null });
  expect(run).not.toHaveBeenCalled();
});

describe('the version of the installed report worker', () => {
  const environment = process.env;
  beforeEach(() => {
    process.env = { ...environment, CONVEX_SITE_URL: 'https://disciplined-hare-790.convex.site' };
  });
  afterEach(() => {
    process.env = environment;
  });

  const metadata = async (): Promise<unknown> => {
    const request = new Request('https://disciplined-hare-790.convex.site/.well-known/oauth-protected-resource/mcp');
    const response = await handlerOf(mcp)({}, request);
    if (!(response instanceof Response)) throw new Error('Expected a response');
    return response.json();
  };
  const serverInfo = async () => (await answer({ ...message, method: 'initialize', params: {} }, headers, run)).body;

  test('is the server version clients see and is public in the resource metadata', async () => {
    process.env.MCP_WORKER_VERSION = '4.2.0';
    expect(await serverInfo()).toMatchObject({ result: { serverInfo: { name: 'meetcal', version: '4.2.0' } } });
    expect(await metadata()).toMatchObject({ scopes_supported: ['read'], report_worker_version: '4.2.0' });
  });

  test('is unknown until a worker is installed with one', async () => {
    delete process.env.MCP_WORKER_VERSION;
    expect(await serverInfo()).toMatchObject({ result: { serverInfo: { version: 'unknown' } } });
    expect(await metadata()).toMatchObject({ report_worker_version: 'unknown' });
  });
});

test('lists the worker catalog and passes only the name and arguments to the worker', async () => {
  run.mockResolvedValueOnce({ ok: true, text: '{"tools":[{"name":"search"}]}' });
  expect((await answer({ ...message, method: 'tools/list' }, headers, run)).body).toMatchObject({
    result: { tools: [{ name: 'search' }] },
  });
  const result = await answer({ ...message, params: { ...message.params, pass: 'untrusted' } }, headers, run);
  expect(run).toHaveBeenLastCalledWith(JSON.stringify(message.params));
  expect(result.body).toMatchObject({ result: { structuredContent: { rows: [{ total: 200 }] } } });
});

test.each(['csv', 'table'])('keeps %s as text', async (format) => {
  run.mockResolvedValueOnce({ ok: true, text: 'Name' });
  const params = { name: 'meets', arguments: { format } };
  expect((await answer({ ...message, params }, headers, run)).body).toEqual({
    jsonrpc: '2.0',
    id: 7,
    result: { content: [{ type: 'text', text: 'Name' }] },
  });
});

test('reports worker failures and rejects invalid requests before execution', async () => {
  expect((await answer(null, headers, run)).status).toBe(400);
  expect((await answer({ ...message, params: { name: 'search', arguments: [] } }, headers, run)).status).toBe(400);
  expect((await answer(message, new Headers({ 'MCP-Protocol-Version': 'unknown' }), run)).status).toBe(400);
  expect(run).not.toHaveBeenCalled();
  run.mockResolvedValueOnce({ ok: false, text: 'Subscription required' });
  expect((await answer(message, headers, run)).body).toMatchObject({ result: { isError: true } });
});

test('modern clients must identify the same tool in headers and body', async () => {
  const version = '2026-07-28';
  const params = { ...message.params, _meta: { 'io.modelcontextprotocol/protocolVersion': version } };
  const requestHeaders = new Headers({ 'MCP-Protocol-Version': version, 'Mcp-Method': message.method, 'Mcp-Name': 'wrong' });
  expect((await answer({ ...message, params }, requestHeaders, run)).status).toBe(400);
  expect(run).not.toHaveBeenCalled();
  requestHeaders.set('Mcp-Name', params.name);
  expect((await answer({ ...message, params }, requestHeaders, run)).body).toMatchObject({ result: { resultType: 'complete' } });
});

describe('hosted access', () => {
  const before = process.env.MCP_WORKER_ID;
  afterEach(() => {
    if (before === undefined) delete process.env.MCP_WORKER_ID;
    else process.env.MCP_WORKER_ID = before;
  });

  test('only a current subscriber gets a pass and a deleted user cannot run reports', async () => {
    process.env.MCP_WORKER_ID = '_storage:worker';
    const { ctx } = fakeMutationCtx({
      access_passes: [{ current: 'active', previous: null, rotatedAt: Date.now() }],
      entitlements: [
        { userId: 'paid', active: true, expiresAt: null },
        { userId: 'expired', active: true, expiresAt: 1 },
      ],
      deleted_users: [{ userId: 'deleted' }],
    });
    const access = handlerOf(worker);
    expect(await access(ctx, { userId: 'paid' })).toEqual({ file: '_storage:worker', pass: 'active' });
    for (const userId of ['expired', 'free']) expect(await access(ctx, { userId })).toEqual({ file: '_storage:worker', pass: null });
    expect(await access(ctx, { userId: 'deleted' })).toBeNull();
  });
});

test('clients can retry with a supported version after checking the headers', async () => {
  const requested = '2099-01-01';
  const params = { _meta: { 'io.modelcontextprotocol/protocolVersion': requested } };
  const request = { ...message, method: 'ping', params };
  const versionHeaders = new Headers({ 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'ping' });
  expect((await answer(request, versionHeaders, run)).body).toMatchObject({ error: { code: -32020 } });
  versionHeaders.set('MCP-Protocol-Version', requested);
  expect((await answer(request, versionHeaders, run)).body).toMatchObject({
    error: { code: -32022, data: { requested, supported: expect.arrayContaining(['2026-07-28', '2025-11-25']) } },
  });
});

test('a partial report keeps the CLI warning alongside the structured results', async () => {
  const warning = 'Showing the start list without bests.';
  const result = await answer(message, headers, async () => ({ ok: true, text: '[]', warning }));
  expect(result.body).toMatchObject({
    result: { content: [{ type: 'text', text: '[]' }, { type: 'text', text: warning }], structuredContent: { rows: [] } },
  });
});
