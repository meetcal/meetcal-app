import { afterEach, expect, it, vi } from 'vitest';
import { api, internal } from '../../convex/_generated/api';
import { chaosBackend } from './world';

const issuer = 'https://www.meetcal.app';
const resource = 'https://www.meetcal.app/mcp';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('each worker upload gets a new storage URL', async () => {
  const t = chaosBackend();
  const first = await t.mutation(internal.mcpAccess.uploadUrl, {});
  expect(first).toBeTruthy();
  expect(await t.mutation(internal.mcpAccess.uploadUrl, {})).not.toBe(first);
});

const redirect = 'http://127.0.0.1:39000/callback';
const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const challenge = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';

it('registers a public client, requires consent and PKCE, consumes the code once and revokes access', async () => {
  vi.stubEnv('CONVEX_SITE_URL', 'https://disciplined-hare-790.convex.site');
  const t = chaosBackend();
  const user = t.withIdentity({ subject: 'user_test', issuer: 'https://clerk.meetcal.app', sid: 'session' });
  const post = (path: string, body: string) => t.fetch(path, { method: 'POST', body });
  const metadata = await t.fetch('/.well-known/oauth-protected-resource/mcp');
  expect(await metadata.json()).toMatchObject({ resource, authorization_servers: [issuer] });
  expect(await (await t.fetch('/.well-known/oauth-authorization-server')).json()).toMatchObject({
    registration_endpoint: issuer + '/oauth/register', code_challenge_methods_supported: ['S256'],
  });
  const registration = await post('/oauth/register', JSON.stringify({ client_name: 'Codex', redirect_uris: [redirect] }));
  expect(registration.status).toBe(201);
  const clientId: unknown = (await registration.json()).client_id;
  if (typeof clientId !== 'string') throw new Error('Missing client');
  const params = new URLSearchParams({ client_id: clientId, redirect_uri: redirect, resource, state: 'nonce',
    response_type: 'code', code_challenge_method: 'S256', code_challenge: challenge });
  const authorize = async () => {
    const response = await t.fetch('/oauth/authorize?' + params);
    expect(response.status).toBe(302);
    const request = new URL(response.headers.get('location') ?? '').searchParams.get('connector');
    if (!request) throw new Error('Missing request');
    return request;
  };
  const denied = await authorize();
  expect(await user.mutation(api.connectors.decide, { request: denied, approve: false })).toContain('error=access_denied');
  expect(await user.mutation(api.connectors.decide, { request: denied, approve: true })).toBeNull();
  const request = await authorize();
  await expect(t.mutation(api.connectors.decide, { request, approve: true })).rejects.toThrow();
  expect(await user.query(api.connectors.describe, { request })).toEqual({ name: 'Codex', redirect, days: 90 });
  const callback = new URL(await user.mutation(api.connectors.decide, { request, approve: true }) ?? '');
  expect(callback.searchParams.get('state')).toBe('nonce');
  expect(callback.searchParams.get('iss')).toBe(issuer);
  const exchange = (proof: string) => post('/oauth/token', new URLSearchParams({
    grant_type: 'authorization_code', client_id: clientId, redirect_uri: redirect, resource,
    code: callback.searchParams.get('code') ?? '', code_verifier: proof,
  }).toString());
  expect((await exchange('x'.repeat(43))).status).toBe(400);
  const response = await exchange(verifier);
  expect(response.status).toBe(200);
  expect((await exchange(verifier)).status).toBe(400);
  const token: unknown = (await response.json()).access_token;
  if (typeof token !== 'string') throw new Error('Missing token');
  const ping = () => t.fetch('/mcp', { method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
  });
  expect((await ping()).status).toBe(200);
  expect(await user.mutation(api.connectors.revoke, {})).toBe(1);
  expect((await ping()).status).toBe(401);
  params.set('redirect_uri', 'https://example.com/callback');
  expect((await t.fetch('/oauth/authorize?' + params)).status).toBe(400);
  await t.mutation(internal.connectors.cleanup, {});
});

it('refuses unknown registrations and grants', async () => {
  const t = chaosBackend();
  const clientId = await t.mutation(internal.connectors.register, { name: 'Test', redirects: [redirect] });
  if (!clientId) throw new Error('Missing registration');
  const args = { key: 'test', clientId, redirect: 'https://example.com', challenge };
  expect(await t.mutation(internal.connectors.start, { ...args, state: '' })).toBe('invalid');
  expect(await t.mutation(internal.connectors.exchange, { ...args, tokenHash: 'missing' })).toBe(false);
});

it('reserves the last slot for one approval while ignoring expired grants', async () => {
  vi.stubEnv('CONVEX_SITE_URL', 'https://dev.convex.site');
  const t = chaosBackend();
  const userId = 'user_limit';
  const user = t.withIdentity({ subject: userId, issuer: 'https://clerk.meetcal.app' });
  const clientId = await t.mutation(internal.connectors.register, { name: 'Test', redirects: [redirect] });
  if (!clientId) throw new Error('Missing registration');
  await t.run(async (ctx) => {
    for (let i = 0; i < 20; i++) {
      await ctx.db.insert('connector_grants', {
        key: String(i), clientId, userId, name: 'Test', stage: 'active', redirect: '', challenge: '', state: '',
        expiresAt: Date.now() + (i === 0 ? -1 : 60_000),
      });
    }
  });
  const pending = async () => {
    const params = new URLSearchParams({ client_id: clientId, redirect_uri: redirect, response_type: 'code',
      code_challenge_method: 'S256', code_challenge: challenge });
    const response = await t.fetch('/oauth/authorize?' + params);
    return new URL(response.headers.get('location') ?? '').searchParams.get('connector') ?? '';
  };
  const first = await pending();
  const second = await pending();
  expect(await user.mutation(api.connectors.decide, { request: first, approve: true })).toContain('code=');
  expect(await user.mutation(api.connectors.decide, { request: second, approve: true })).toContain('error=access_denied');
  await t.mutation(internal.connectors.cleanup, {});
  expect(await user.mutation(api.connectors.revoke, {})).toBe(20);
});
