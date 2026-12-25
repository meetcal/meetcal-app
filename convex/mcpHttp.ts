import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';
import { connectorIssuer, ACCESS_SECONDS } from './connectors';
import { attempting, computing, runHandler } from './lib/effects';
import { base64Url } from './lib/jwt';
import { randomHex, sha256Hex } from './lib/tokens';
import { isRecord } from './lib/json';
import { internal } from './_generated/api';
import { httpAction, type ActionCtx } from './_generated/server';
import { answer, rpcError, workerVersion } from './lib/mcp';

const MAX_BYTES = 64 * 1024;
const METADATA = '/.well-known/oauth-protected-resource';
const PATH = '/mcp';
const HEADERS = {
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Method, Mcp-Name',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
  'Access-Control-Expose-Headers': 'WWW-Authenticate',
  'Cache-Control': 'no-store',
  'Content-Type': 'application/json',
  Vary: 'Origin',
};

async function readBody(request: Request, limit: number) {
  const reader = request.body?.getReader();
  if (!reader) return undefined;
  const decoder = new TextDecoder();
  let size = 0;
  let body = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return undefined;
    }
    body += decoder.decode(value, { stream: true });
  }
  return body + decoder.decode();
}

const parsedBody = Effect.fnUntraced(function* (request: Request, limit: number) {
  const body = yield* attempting(() => readBody(request, limit));
  return body === undefined ? undefined : yield* computing((): unknown => JSON.parse(body));
});

type Respond = (status: number, body?: unknown, extra?: Record<string, string>) => Response;

const answerCall = Effect.fnUntraced(function* (ctx: ActionCtx, request: Request, publicOrigin: string, respond: Respond) {
  const token = request.headers.get('authorization')?.match(/^Bearer (mc_mcp_[a-f0-9]{64})$/i)?.[1];
  const userId = token && (yield* attempting(async () => ctx.runQuery(internal.connectors.owner, { key: await sha256Hex(token) })));
  if (!userId) return respond(401, { error: 'invalid_token' }, { 'WWW-Authenticate': `Bearer resource_metadata="${publicOrigin}${METADATA}${PATH}"` });
  if (request.method !== 'POST') return respond(405, null, { Allow: 'POST, OPTIONS' });
  if (request.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json') return respond(415);
  const message = yield* Effect.result(parsedBody(request, MAX_BYTES));
  if (Result.isFailure(message)) return respond(400, rpcError(null, -32700, 'Invalid JSON').body);
  if (message.success === undefined) return respond(413);
  const { status, body } = yield* answer(message.success, request.headers, (call) => attempting(() => ctx.runAction(internal.mcpWorker.run, { userId, call })));
  return respond(status, body);
});

export const mcp = httpAction(async (ctx, request) => {
  const publicOrigin = connectorIssuer();
  const resource = publicOrigin + PATH;
  const origin = request.headers.get('origin');
  const metadata = new URL(request.url).pathname.startsWith(METADATA);
  const trusted = [publicOrigin, ...(process.env.MCP_ALLOWED_ORIGINS ?? '').split(',')];
  if (!metadata && origin && !trusted.includes(origin)) return new Response(null, { status: 403 });
  const headers = { ...HEADERS, 'Access-Control-Allow-Origin': metadata ? '*' : (origin ?? publicOrigin) };
  const respond: Respond = (status, body = null, extra = {}) =>
    new Response(body === null ? null : JSON.stringify(body), { status, headers: { ...headers, ...extra } });
  if (request.method === 'OPTIONS') return respond(204);
  if (metadata) {
    return respond(200, {
      resource,
      authorization_servers: [publicOrigin],
      scopes_supported: ['read'],
      bearer_methods_supported: ['header'],
      report_worker_version: workerVersion(),
    });
  }
  const unavailable = () => respond(503, rpcError(null, -32603, 'MeetCal is temporarily unavailable').body);
  return runHandler(answerCall(ctx, request, publicOrigin, respond).pipe(Effect.catchCause(() => Effect.sync(unavailable))));
});

export function registerMcp(router: import('convex/server').HttpRouter) {
  for (const path of [SERVER, AUTHORIZE, REGISTER, TOKEN]) {
    router.route({ path, method: path === REGISTER || path === TOKEN ? 'POST' : 'GET', handler: oauth });
    router.route({ path, method: 'OPTIONS', handler: oauth });
  }
  for (const method of ['GET', 'POST', 'OPTIONS', 'DELETE'] as const) router.route({ path: PATH, method, handler: mcp });
  for (const path of [METADATA, METADATA + PATH]) {
    for (const method of ['GET', 'OPTIONS'] as const) router.route({ path, method, handler: mcp });
  }
}

const SERVER = '/.well-known/oauth-authorization-server';
const REGISTER = '/oauth/register';
const AUTHORIZE = '/oauth/authorize';
const TOKEN = '/oauth/token';
const OAUTH_BYTES = 8192;
const PUBLIC_CLIENT = {
  response_types: ['code'],
  grant_types: ['authorization_code'],
  token_endpoint_auth_method: 'none',
};

function validRedirect(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 512 || value.includes('#') || !URL.canParse(value)) return false;
  const url = new URL(value);
  if (url.username || url.password || ['iss', 'state', 'error', 'code'].some((key) => url.searchParams.has(key))) return false;
  return url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
}

function registeredClient(data: unknown) {
  if (!isRecord(data) || (data.token_endpoint_auth_method ?? 'none') !== 'none') return null;
  const redirects: unknown = data.redirect_uris;
  if (!Array.isArray(redirects) || !redirects.length || redirects.length > 5 || !redirects.every(validRedirect)) return null;
  const name = typeof data.client_name === 'string' ? data.client_name.trim().slice(0, 100) : '';
  return { redirects, name: name || 'Unnamed client' };
}

function oauthJson(body: unknown, status = 200) {
  return new Response(body === null ? null : JSON.stringify(body), {
    status, headers: { ...HEADERS, 'Access-Control-Allow-Origin': '*' },
  });
}

function invalid(error = 'invalid_request', status = 400) {
  return oauthJson({ error }, status);
}

const answerLogin = Effect.fnUntraced(function* (ctx: ActionCtx, request: Request) {
  if (request.method === 'OPTIONS') return oauthJson(null, 204);
  const issuer = yield* computing(connectorIssuer);
  const { pathname, searchParams } = new URL(request.url);
  if (pathname === SERVER) return oauthJson({
    issuer, authorization_endpoint: issuer + AUTHORIZE, token_endpoint: issuer + TOKEN,
    registration_endpoint: issuer + REGISTER, scopes_supported: ['read'],
    response_types_supported: PUBLIC_CLIENT.response_types, grant_types_supported: PUBLIC_CLIENT.grant_types,
    token_endpoint_auth_methods_supported: ['none'], code_challenge_methods_supported: ['S256'],
    authorization_response_iss_parameter_supported: true,
  });
  const raw = request.method === 'POST' ? yield* attempting(() => readBody(request, OAUTH_BYTES)) : '';
  if (raw === undefined || request.url.length > OAUTH_BYTES) return invalid();
  if (pathname === REGISTER) {
    const client = yield* computing(() => registeredClient(JSON.parse(raw))).pipe(Effect.orElseSucceed(() => null));
    if (!client) return invalid('invalid_client_metadata');
    const id = yield* attempting(() => ctx.runMutation(internal.connectors.register, client));
    if (!id) return invalid('temporarily_unavailable', 429);
    return oauthJson({ ...PUBLIC_CLIENT, client_id: id, client_name: client.name, redirect_uris: client.redirects }, 201);
  }
  const params = pathname === AUTHORIZE ? searchParams : new URLSearchParams(raw);
  const clientId = params.get('client_id') ?? '';
  const redirect = params.get('redirect_uri') ?? '';
  if (!clientId || clientId.length > 512 || !validRedirect(redirect)) return invalid();
  if (params.has('resource') && params.get('resource') !== issuer + PATH) return invalid('invalid_target');
  if (pathname === AUTHORIZE) {
    const state = params.get('state') ?? '';
    const challenge = params.get('code_challenge') ?? '';
    if (params.get('response_type') !== 'code' || params.get('code_challenge_method') !== 'S256' ||
        !/^[\w-]{43}$/.test(challenge) || state.length > 1024) return invalid();
    if (params.get('scope') && params.get('scope') !== 'read') return invalid('invalid_scope');
    const requestId = randomHex(32);
    const result = yield* attempting(async () =>
      ctx.runMutation(internal.connectors.start, { key: await sha256Hex(requestId), clientId, redirect, state, challenge }));
    if (result === 'busy') return invalid('temporarily_unavailable', 429);
    if (result !== 'ok') return invalid();
    const website = process.env.MCP_CONSENT_ORIGIN ?? issuer;
    return new Response(null, { status: 302, headers: {
      Location: website + '/link?connector=' + requestId, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
    } });
  }
  if (params.get('grant_type') !== 'authorization_code') return invalid('unsupported_grant_type');
  const verifier = params.get('code_verifier') ?? '';
  const code = params.get('code') ?? '';
  if (!/^[\w.~-]{43,128}$/.test(verifier) || !/^[a-f0-9]{64}$/.test(code)) return invalid('invalid_grant');
  const digest = yield* attempting(() => crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const challenge = base64Url(new Uint8Array(digest));
  const token = 'mc_mcp_' + randomHex(32);
  const exchanged = yield* attempting(async () =>
    ctx.runMutation(internal.connectors.exchange, { key: await sha256Hex(code), clientId, redirect, challenge, tokenHash: await sha256Hex(token) }));
  return exchanged ? oauthJson({ access_token: token, token_type: 'Bearer', expires_in: ACCESS_SECONDS, scope: 'read' }) : invalid('invalid_grant');
});

export const oauth = httpAction((ctx, request): Promise<Response> => runHandler(answerLogin(ctx, request)));
