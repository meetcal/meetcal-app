import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import https from 'node:https';
import { Readable } from 'node:stream';

import { errorMessage } from '../../convex/lib/errors';
import { UNBLOCK_URL } from '../../convex/scrapers/lib/browserless';
import { NEW_ENGLAND_ITEMS_QUERY_URL } from '../../convex/scrapers/parse/wso/newEngland';

export type SourceRequest = { method: string; url: string; body: string | null; headers: Record<string, string>; ca?: readonly string[]; signal?: AbortSignal };
export type SourceResponse = { status: number; contentType: string; body: Uint8Array };
export type Exchange = Pick<SourceRequest, 'method' | 'url' | 'body'> & { response: SourceResponse | null; error?: string };
export type Transport = (request: SourceRequest) => Promise<SourceResponse>;

const POSTS_THAT_ONLY_READ: ReadonlySet<string> = new Set([UNBLOCK_URL, NEW_ENGLAND_ITEMS_QUERY_URL]);
const CONVEX_HOST = /(?:^|\.)convex\.(?:cloud|site|dev)$/i;

class RequestRefused extends Error {
  override readonly name = 'RequestRefused';
}

export function refusalOf({ method, url }: Pick<SourceRequest, 'method' | 'url'>): string | null {
  if (CONVEX_HOST.test(new URL(url).hostname)) return `a verified scraper may not call Convex: ${method} ${url}`;
  if (method === 'GET' || method === 'HEAD' || (method === 'POST' && POSTS_THAT_ONLY_READ.has(url))) return null;
  return `a verified scraper may only read: ${method} ${url}`;
}

const realFetch = globalThis.fetch;

const extraCertificates = () => (process.env.NODE_EXTRA_CA_CERTS ? [readFileSync(process.env.NODE_EXTRA_CA_CERTS, 'utf8')] : []);

export const liveTransport: Transport = async ({ method, url, body, headers, ca, signal }) => {
  const trust = ca ? { tls: { ca: [...ca, ...extraCertificates()] } } : {};
  const response = await realFetch(url, { method, headers, body, signal, ...trust });
  return { status: response.status, contentType: response.headers.get('content-type') ?? '', body: new Uint8Array(await response.arrayBuffer()) };
};

const NO_BODY_STATUSES: ReadonlySet<number> = new Set([204, 205, 304]);

const asFetchResponse = ({ status, contentType, body }: SourceResponse) =>
  new Response(NO_BODY_STATUSES.has(status) ? null : Uint8Array.from(body), { status, headers: { 'content-type': contentType } });

type HttpsOptions = { headers?: Record<string, string>; ca?: string[]; signal?: AbortSignal };

function httpsRequestOver(send: Transport) {
  return (url: string, options: HttpsOptions, onResponse: (response: Readable & { statusCode: number }) => void) => {
    const request = new EventEmitter();
    const end = () => {
      send({ method: 'GET', url, body: null, headers: options.headers ?? {}, ca: options.ca, signal: options.signal }).then(
        ({ status, body }) => onResponse(Object.assign(Readable.from([Buffer.from(body)]), { statusCode: status })),
        (error: unknown) => request.emit('error', error),
      );
    };
    return Object.assign(request, { end });
  };
}

export type SourceNetwork = { exchanges: Exchange[]; refused: string[]; restore: () => void };

export function installSourceNetwork(transport: Transport): SourceNetwork {
  const exchanges: Exchange[] = [];
  const refused: string[] = [];
  const send: Transport = async (request) => {
    const { method, url, body } = request;
    const refusal = refusalOf(request);
    if (refusal !== null) {
      refused.push(refusal);
      throw new RequestRefused(refusal);
    }
    const exchange: Exchange = { method, url, body, response: null };
    exchanges.push(exchange);
    try {
      exchange.response = await transport(request);
      return exchange.response;
    } catch (error) {
      exchange.error = errorMessage(error);
      throw error;
    }
  };
  const fetchBefore = globalThis.fetch;
  const requestBefore = https.request;
  const guardedFetch = async (input: string | URL | Request, init: RequestInit = {}) => {
    if (input instanceof Request) throw new RequestRefused('a verified scraper calls fetch with a URL, not a Request');
    if (init.body !== undefined && init.body !== null && typeof init.body !== 'string') throw new RequestRefused('a verified scraper sends text bodies only');
    return asFetchResponse(
      await send({
        method: (init.method ?? 'GET').toUpperCase(),
        url: String(input),
        body: init.body ?? null,
        headers: Object.fromEntries(new Headers(init.headers)),
        signal: init.signal ?? undefined,
      }),
    );
  };
  Object.assign(globalThis, { fetch: guardedFetch });
  Object.assign(https, { request: httpsRequestOver(send) });
  return {
    exchanges,
    refused,
    restore: () => {
      Object.assign(globalThis, { fetch: fetchBefore });
      Object.assign(https, { request: requestBefore });
    },
  };
}

export const requestKey = ({ method, url, body }: Pick<SourceRequest, 'method' | 'url' | 'body'>) => JSON.stringify([method, url, body]);

export function replayTransport(recorded: readonly Exchange[]): Transport {
  const byRequest = new Map(recorded.map((exchange) => [requestKey(exchange), exchange]));
  return async (request) => {
    const response = byRequest.get(requestKey(request))?.response;
    if (!response) throw new Error(`not in the snapshot: ${request.method} ${request.url}`);
    return response;
  };
}
