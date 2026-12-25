/** @jest-environment node */
import { getFunctionName, type FunctionReference } from 'convex/server';
import { mcp, oauth } from '../convex/mcpHttp';
import { handlerOf } from './support/fakeDb';

const SITE = 'https://site.test';
const TOKEN = `mc_mcp_${'a'.repeat(64)}`;
const CALL = { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'search', arguments: { name: 'A' } } };
const CHALLENGE = 'c'.repeat(43);
const REDIRECT = 'https://client.test/back';

type AnyFunction = FunctionReference<'query' | 'mutation' | 'action', 'internal'>;
const answers = (byName: Record<string, unknown>) =>
  jest.fn(async (ref: AnyFunction, _args: Record<string, unknown>) => {
    const answer = byName[getFunctionName(ref)];
    if (answer instanceof Error) throw answer;
    return answer;
  });
const context = (byName: Record<string, unknown> = {}) => {
  const call = answers({ 'connectors:owner': 'user_1', 'mcpWorker:run': { ok: true, text: '[{"total":200}]' }, ...byName });
  return { runQuery: call, runMutation: call, runAction: call };
};
const send = (handler: unknown, ctx: ReturnType<typeof context>, request: Request) => handlerOf<Request, Response>(handler)(ctx, request);
const mcpRequest = (body: BodyInit | null, headers: Record<string, string> = {}, method = 'POST') =>
  new Request(`${SITE}/mcp`, { method, body, headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json', ...headers }, duplex: 'half' } as RequestInit);
const oauthRequest = (path: string, body?: string) => new Request(`${SITE}${path}`, body === undefined ? {} : { method: 'POST', body });
const read = async (response: Response) => ({ status: response.status, body: JSON.parse((await response.text()) || 'null') as unknown });

const siteBefore = process.env.CONVEX_SITE_URL;
beforeEach(() => { process.env.CONVEX_SITE_URL = SITE; });
afterAll(() => {
  if (siteBefore === undefined) delete process.env.CONVEX_SITE_URL;
  else process.env.CONVEX_SITE_URL = siteBefore;
});

describe('the MCP endpoint', () => {
  test('answers a tool call with the report, run for the owner of the token', async () => {
    const ctx = context();
    expect(await read(await send(mcp, ctx, mcpRequest(JSON.stringify(CALL))))).toMatchObject({ status: 200, body: { id: 7, result: { structuredContent: { rows: [{ total: 200 }] } } } });
    expect(ctx.runAction.mock.calls.at(-1)?.[1]).toEqual({ userId: 'user_1', call: JSON.stringify(CALL.params) });
  });

  test('asks for a login when the token is missing, malformed or unknown', async () => {
    for (const [ctx, headers] of [[context(), { Authorization: '' }], [context(), { Authorization: 'Bearer nope' }], [context({ 'connectors:owner': null }), {}]] as const) {
      const response = await send(mcp, ctx, mcpRequest('{}', headers));
      expect(response.status).toBe(401);
      expect(response.headers.get('WWW-Authenticate')).toContain('/.well-known/oauth-protected-resource/mcp');
    }
  });

  test('refuses another origin, method, content type or an oversized body before running a report', async () => {
    const ctx = context();
    expect((await send(mcp, ctx, mcpRequest('{}', { Origin: 'https://evil.test' }))).status).toBe(403);
    expect((await send(mcp, ctx, mcpRequest(null, {}, 'GET'))).status).toBe(405);
    expect((await send(mcp, ctx, mcpRequest('{}', { 'Content-Type': 'text/plain' }))).status).toBe(415);
    expect((await send(mcp, ctx, mcpRequest(null))).status).toBe(413);
    expect((await send(mcp, ctx, mcpRequest(' '.repeat(64 * 1024 + 1)))).status).toBe(413);
    expect(ctx.runAction.mock.calls.map(([ref]) => getFunctionName(ref))).not.toContain('mcpWorker:run');
  });

  test('names invalid JSON, also when the body stops arriving', async () => {
    const dropped = new ReadableStream({ start: (controller) => controller.error(new Error('connection lost')) });
    for (const body of ['{', dropped]) {
      expect(await read(await send(mcp, context(), mcpRequest(body)))).toMatchObject({ status: 400, body: { id: null, error: { code: -32700, message: 'Invalid JSON' } } });
    }
  });

  test.each([
    ['the token lookup fails', { 'connectors:owner': new Error('database down') }],
    ['the worker fails', { 'mcpWorker:run': new Error('MCP worker unavailable') }],
    ['the report is not JSON', { 'mcpWorker:run': { ok: true, text: 'nonsense' } }],
    ['the report is not a list or an object', { 'mcpWorker:run': { ok: true, text: '7' } }],
  ])('says MeetCal is unavailable when %s, without the reason', async (_what, byName) => {
    const answer = await read(await send(mcp, context(byName), mcpRequest(JSON.stringify(CALL))));
    expect(answer).toEqual({ status: 503, body: { jsonrpc: '2.0', id: null, error: { code: -32603, message: 'MeetCal is temporarily unavailable' } } });
  });

  test('says MeetCal is unavailable when the worker answers a catalog request with nothing', async () => {
    const ctx = context({ 'mcpWorker:run': null });
    expect(await read(await send(mcp, ctx, mcpRequest(JSON.stringify({ ...CALL, method: 'tools/list' }))))).toMatchObject({ status: 503, body: { id: null, error: { message: 'MeetCal is temporarily unavailable' } } });
  });

  test('says the tool catalog is unavailable when the worker refuses it', async () => {
    const ctx = context({ 'mcpWorker:run': { ok: false, text: 'no' } });
    expect(await read(await send(mcp, ctx, mcpRequest(JSON.stringify({ ...CALL, method: 'tools/list' }))))).toMatchObject({ status: 503, body: { id: 7, error: { message: 'Tool catalog unavailable' } } });
  });
});

describe('the MCP login', () => {
  const authorize = `/oauth/authorize?${new URLSearchParams({ client_id: 'client_1', redirect_uri: REDIRECT, response_type: 'code', code_challenge: CHALLENGE, code_challenge_method: 'S256', state: 's' })}`;
  const exchange = new URLSearchParams({ client_id: 'client_1', redirect_uri: REDIRECT, grant_type: 'authorization_code', code: 'b'.repeat(64), code_verifier: 'v'.repeat(43) }).toString();
  const registration = JSON.stringify({ redirect_uris: [REDIRECT], client_name: 'Client' });

  test('registers a client, starts a login and exchanges its code', async () => {
    const ctx = context({ 'connectors:register': 'client_1', 'connectors:start': 'ok', 'connectors:exchange': true });
    expect(await read(await send(oauth, ctx, oauthRequest('/oauth/register', registration)))).toMatchObject({ status: 201, body: { client_id: 'client_1', client_name: 'Client', redirect_uris: [REDIRECT] } });
    const started = await send(oauth, ctx, oauthRequest(authorize));
    expect(started.status).toBe(302);
    expect(started.headers.get('Location')).toMatch(/\/link\?connector=[a-f0-9]{64}$/);
    expect(await read(await send(oauth, ctx, oauthRequest('/oauth/token', exchange)))).toMatchObject({ status: 200, body: { token_type: 'Bearer', scope: 'read', access_token: expect.stringMatching(/^mc_mcp_[a-f0-9]{64}$/) } });
  });

  test.each([
    ['a registration that is not JSON', '/oauth/register', '{', {}, 400, 'invalid_client_metadata'],
    ['a registration while too many arrive', '/oauth/register', registration, { 'connectors:register': null }, 429, 'temporarily_unavailable'],
    ['a login while too many start', authorize, undefined, { 'connectors:start': 'busy' }, 429, 'temporarily_unavailable'],
    ['a login for an unknown client', authorize, undefined, { 'connectors:start': 'invalid' }, 400, 'invalid_request'],
    ['a code that was used', '/oauth/token', exchange, { 'connectors:exchange': false }, 400, 'invalid_grant'],
    ['an oversized body', '/oauth/token', 'x'.repeat(8193), {}, 400, 'invalid_request'],
  ])('refuses %s', async (_what, path, body, byName, status, error) => {
    expect(await read(await send(oauth, context(byName), oauthRequest(path, body)))).toEqual({ status, body: { error } });
  });

  test('fails with the original error when the database does', async () => {
    const down = new Error('database down');
    await expect(send(oauth, context({ 'connectors:register': down }), oauthRequest('/oauth/register', registration))).rejects.toBe(down);
    await expect(send(oauth, context({ 'connectors:start': down }), oauthRequest(authorize))).rejects.toBe(down);
    await expect(send(oauth, context({ 'connectors:exchange': down }), oauthRequest('/oauth/token', exchange))).rejects.toBe(down);
  });
});
