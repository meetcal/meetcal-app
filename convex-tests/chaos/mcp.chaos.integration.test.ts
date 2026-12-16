import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { afterEach, expect, it, vi } from 'vitest';
import { internal } from '../../convex/_generated/api';
import { chaosBackend } from './world';

const issuer = 'https://clerk.example.com';
const resource = 'https://meetcal.app/mcp';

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

it('checks Clerk signature, expiry, resource and token type before handling a request', async () => {
  const t = chaosBackend();
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const key = await exportJWK(publicKey);
  vi.stubEnv('CLERK_ISSUER', issuer);
  vi.stubEnv('CLERK_JWKS_URL', issuer + '/.well-known/jwks.json');
  vi.stubGlobal('fetch', async () => Response.json({ keys: [{ ...key, kid: 'key', alg: 'RS256' }] }));
  const token = (aud = resource, typ = 'at+jwt', expires = '5m') =>
    new SignJWT({ client_id: 'connector' }).setProtectedHeader({ typ, alg: 'RS256', kid: 'key' })
      .setIssuer(issuer).setSubject('user_test').setAudience(aud).setExpirationTime(expires).sign(privateKey);
  const ping = (value: string) => t.fetch('/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + value },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
  });
  const discovery = await t.fetch('/.well-known/oauth-protected-resource/mcp');
  expect(await discovery.json()).toMatchObject({ resource, authorization_servers: [issuer] });
  const missing = await t.fetch('/mcp', { method: 'POST' });
  expect(missing.status).toBe(401);
  expect(missing.headers.get('WWW-Authenticate')).toContain('/.well-known/oauth-protected-resource/mcp');
  const valid = await token();
  for (const invalid of [valid + 'x', await token('another-api'), await token(resource, 'JWT'), await token(resource, 'at+jwt', '-1m')]) {
    expect((await ping(invalid)).status).toBe(401);
  }
  expect((await ping(valid)).status).toBe(200);
});
