import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import https from 'node:https';
import { Readable } from 'node:stream';

import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import * as Semaphore from 'effect/Semaphore';

import { UNBLOCK_URL } from '../../convex/scrapers/lib/browserless';
import { NEW_ENGLAND_ITEMS_QUERY_URL } from '../../convex/scrapers/parse/wso/newEngland';
import { attempt, attemptAsync, type ScriptError } from '../effects/script-error';

export type SourceRequest = { method: string; url: string; body: string | null; headers: Record<string, string>; ca?: readonly string[]; signal?: AbortSignal };
export type SourceResponse = { status: number; contentType: string; body: Uint8Array };
export type Exchange = Pick<SourceRequest, 'method' | 'url' | 'body'> & { response: SourceResponse | null; error?: string };
export type Transport = (request: SourceRequest) => Effect.Effect<SourceResponse, ScriptError>;

const POSTS_THAT_ONLY_READ: ReadonlySet<string> = new Set([UNBLOCK_URL, NEW_ENGLAND_ITEMS_QUERY_URL]);
const CONVEX_HOST = /(?:^|\.)convex\.(?:cloud|site|dev)$/i;

class RequestRefused extends Data.TaggedError('RequestRefused')<{ message: string }> {}

export function refusalOf({ method, url }: Pick<SourceRequest, 'method' | 'url'>): string | null {
  if (CONVEX_HOST.test(new URL(url).hostname)) return `a verified scraper may not call Convex: ${method} ${url}`;
  if (method === 'GET' || method === 'HEAD' || (method === 'POST' && POSTS_THAT_ONLY_READ.has(url))) return null;
  return `a verified scraper may only read: ${method} ${url}`;
}

const realFetch = globalThis.fetch;

const extraCertificates = () => (process.env.NODE_EXTRA_CA_CERTS ? [readFileSync(process.env.NODE_EXTRA_CA_CERTS, 'utf8')] : []);

export const liveTransport: Transport = ({ method, url, body, headers, ca, signal }) => attemptAsync(async (interrupted) => {
  const trust = ca ? { tls: { ca: [...ca, ...extraCertificates()] } } : {};
  const response = await realFetch(url, { method, headers, body, signal: signal ? AbortSignal.any([signal, interrupted]) : interrupted, ...trust });
  return { status: response.status, contentType: response.headers.get('content-type') ?? '', body: new Uint8Array(await response.arrayBuffer()) };
});

const NO_BODY_STATUSES: ReadonlySet<number> = new Set([204, 205, 304]);

const asFetchResponse = ({ status, contentType, body }: SourceResponse) =>
  new Response(NO_BODY_STATUSES.has(status) ? null : Uint8Array.from(body), { status, headers: { 'content-type': contentType } });

type HttpsOptions = { headers?: Record<string, string>; ca?: string[]; signal?: AbortSignal };

const requested = <A>(work: Effect.Effect<A, RequestRefused | ScriptError>) =>
  Effect.runPromise(work.pipe(Effect.mapError((failure) => failure._tag === 'ScriptError' && Object.hasOwn(failure, 'cause') ? failure.cause : failure)));

function httpsRequestOver(send: ReturnType<typeof sourceRequests>['send']) {
  return (url: string, options: HttpsOptions, onResponse: (response: Readable & { statusCode: number }) => void) => {
    const request = new EventEmitter();
    const end = () => {
      requested(send({ method: 'GET', url, body: null, headers: options.headers ?? {}, ca: options.ca, signal: options.signal })).then(
        ({ status, body }) => onResponse(Object.assign(Readable.from([Buffer.from(body)]), { statusCode: status })),
        (error: unknown) => request.emit('error', error),
      );
    };
    return Object.assign(request, { end });
  };
}

type SourceNetwork = { exchanges: Exchange[]; refused: string[] };

export function sourceRequests(transport: Transport) {
  const exchanges: Exchange[] = [];
  const refused: string[] = [];
  const send = Effect.fnUntraced(function* (request: SourceRequest) {
    const { method, url, body } = request;
    const refusal = yield* attempt(() => refusalOf(request));
    if (refusal !== null) {
      refused.push(refusal);
      return yield* new RequestRefused({ message: refusal });
    }
    const exchange: Exchange = { method, url, body, response: null };
    exchanges.push(exchange);
    const response = yield* transport(request).pipe(
      Effect.tapError((failure) => Effect.sync(() => { exchange.error = failure.message; })),
    );
    exchange.response = response;
    return response;
  });
  return { exchanges, refused, send };
}

const replaceDuringJob = <T extends object, K extends keyof T>(target: T, key: K, replacement: unknown) =>
  Effect.acquireRelease(
    attempt(() => {
      const original = target[key];
      Object.assign(target, { [key]: replacement });
      return original;
    }),
    (original) => Effect.sync(() => { target[key] = original; }),
  );

const installSourceNetwork = Effect.fnUntraced(function* (transport: Transport) {
  const { send, exchanges, refused } = sourceRequests(transport);
  const guardedFetch = Effect.fnUntraced(function* (input: string | URL | Request, init: RequestInit = {}) {
    if (input instanceof Request) return yield* new RequestRefused({ message: 'a verified scraper calls fetch with a URL, not a Request' });
    const body = init.body ?? null;
    if (body !== null && typeof body !== 'string') return yield* new RequestRefused({ message: 'a verified scraper sends text bodies only' });
    const request = yield* attempt(() => ({
      method: (init.method ?? 'GET').toUpperCase(),
      url: String(input),
      body,
      headers: Object.fromEntries(new Headers(init.headers)),
      signal: init.signal ?? undefined,
    }));
    const response = yield* send(request);
    return yield* attempt(() => asFetchResponse(response));
  });
  const read = (input: string | URL | Request, init?: RequestInit) => requested(guardedFetch(input, init));
  yield* replaceDuringJob(globalThis, 'fetch', read);
  yield* replaceDuringJob(https, 'request', httpsRequestOver(send));
  return { exchanges, refused };
});

const networkAccess = Semaphore.makeUnsafe(1);

export const withSourceNetwork = <A, E>(transport: Transport, use: (network: SourceNetwork) => Effect.Effect<A, E>) =>
  installSourceNetwork(transport).pipe(
    Effect.flatMap(use),
    Effect.scoped,
    Effect.uninterruptible,
    networkAccess.withPermits(1),
  );

export const requestKey = ({ method, url, body }: Pick<SourceRequest, 'method' | 'url' | 'body'>) => JSON.stringify([method, url, body]);

export function replayTransport(recorded: readonly Exchange[]): Transport {
  const byRequest = new Map(recorded.map((exchange) => [requestKey(exchange), exchange]));
  return (request) => attempt(() => {
    const response = byRequest.get(requestKey(request))?.response;
    if (!response) throw new Error(`not in the snapshot: ${request.method} ${request.url}`);
    return response;
  });
}
