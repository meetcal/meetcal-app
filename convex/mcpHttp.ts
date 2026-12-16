import { internal } from './_generated/api';
import { httpAction } from './_generated/server';
import { answer, rpcError } from './lib/mcp';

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

let keys: ReturnType<typeof import('jose').createRemoteJWKSet> | undefined;

async function authenticate(request: Request, issuer: string, audience: string) {
  const token = request.headers.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1];
  if (!token) return null;
  const { createRemoteJWKSet, jwtVerify, errors } = await import('jose');
  keys ??= createRemoteJWKSet(new URL(process.env.CLERK_JWKS_URL ?? '/.well-known/jwks.json', issuer));
  try {
    const { payload } = await jwtVerify(token, keys, {
      issuer,
      audience,
      algorithms: ['RS256'],
      typ: 'at+jwt',
      requiredClaims: ['exp', 'sub', 'client_id'],
    });
    return payload.sub?.startsWith('user_') ? payload.sub : null;
  } catch (error) {
    if (
      error instanceof errors.JWTClaimValidationFailed ||
      error instanceof errors.JWTExpired ||
      error instanceof errors.JWTInvalid ||
      error instanceof errors.JWSInvalid ||
      error instanceof errors.JOSEAlgNotAllowed ||
      error instanceof errors.JOSENotSupported ||
      error instanceof errors.JWSSignatureVerificationFailed ||
      error instanceof errors.JWKSNoMatchingKey
    ) return null;
    throw error;
  }
}

async function readMessage(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return undefined;
  const decoder = new TextDecoder();
  let size = 0;
  let body = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      return undefined;
    }
    body += decoder.decode(value, { stream: true });
  }
  const parsed: unknown = JSON.parse(body + decoder.decode());
  return parsed;
}

export const mcp = httpAction(async (ctx, request) => {
  const site = process.env.CONVEX_SITE_URL;
  if (!site) return new Response(null, { status: 503 });
  const publicOrigin = site === 'https://disciplined-hare-790.convex.site' ? 'https://www.meetcal.app' : site;
  const resource = publicOrigin + PATH;
  const origin = request.headers.get('origin');
  const metadata = new URL(request.url).pathname.startsWith(METADATA);
  const trusted = [publicOrigin, ...(process.env.MCP_ALLOWED_ORIGINS ?? '').split(',')];
  if (!metadata && origin && !trusted.includes(origin)) return new Response(null, { status: 403 });
  const headers = { ...HEADERS, 'Access-Control-Allow-Origin': metadata ? '*' : (origin ?? publicOrigin) };
  const respond = (status: number, body: unknown = null, extra = {}) =>
    new Response(body === null ? null : JSON.stringify(body), { status, headers: { ...headers, ...extra } });
  if (request.method === 'OPTIONS') return respond(204);
  const issuer = process.env.CLERK_ISSUER;
  if (!issuer) return respond(503);
  if (metadata) return respond(200, { resource, authorization_servers: [issuer], bearer_methods_supported: ['header'] });
  try {
    const userId = await authenticate(request, issuer, resource);
    if (!userId)
      return respond(
        401,
        { error: 'invalid_token' },
        {
          'WWW-Authenticate': `Bearer resource_metadata="${publicOrigin}${METADATA}${PATH}"`,
        },
      );
    if (request.method !== 'POST') return respond(405, null, { Allow: 'POST, OPTIONS' });
    if (request.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json') return respond(415);
    let message: unknown;
    try {
      message = await readMessage(request);
    } catch {
      return respond(400, rpcError(null, -32700, 'Invalid JSON').body);
    }
    if (message === undefined) return respond(413);
    const { status, body } = await answer(message, request.headers, (call) => ctx.runAction(internal.mcpWorker.run, { userId, call }));
    return respond(status, body);
  } catch {
    return respond(503, rpcError(null, -32603, 'MeetCal is temporarily unavailable').body);
  }
});

export function registerMcp(router: import('convex/server').HttpRouter) {
  for (const method of ['GET', 'POST', 'OPTIONS', 'DELETE'] as const) router.route({ path: PATH, method, handler: mcp });
  for (const path of [METADATA, METADATA + PATH]) {
    for (const method of ['GET', 'OPTIONS'] as const) router.route({ path, method, handler: mcp });
  }
}
