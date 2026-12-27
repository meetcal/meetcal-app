import { isRecord } from '@/lib/is-record';
import { ConvexHttpClient } from 'convex/browser';
import { makeFunctionReference } from 'convex/server';
import { ConvexError } from 'convex/values';

import { getChaosConfig } from '@/config/development';
import { withDevChaos } from '@/lib/api/dev-chaos';
import { createProgressFetch } from '@/lib/api/progress-fetch';
import { TransportRequestError } from '@/lib/api/transport-error';

export type ApiCall = {
  path: string;
  fn: string;
  kind: 'query' | 'mutation' | 'action' | 'clock';
  args: Record<string, unknown>;
  conditional?: boolean;
  token?: string;
  signal?: AbortSignal;
  onProgress?: () => void;
};

export type Transport = (call: ApiCall) => Promise<unknown>;

export const SERVER_PING: ApiCall = { path: '/ping', fn: 'system:ping', kind: 'query', args: {} };

export { TransportRequestError };

const PRODUCTION_CONVEX_URL = 'https://disciplined-hare-790.convex.cloud';

const CONVEX_URL = process.env.EXPO_PUBLIC_CONVEX_URL || PRODUCTION_CONVEX_URL;

type ResponseFacts = { status: number | null; date: string | null };

function baseFetch(onProgress: (() => void) | undefined): typeof fetch {
  if (!onProgress || typeof XMLHttpRequest === 'undefined') return fetch;
  return createProgressFetch({ onProgress });
}

function httpClient(facts: ResponseFacts, call: ApiCall): ConvexHttpClient {
  const send = baseFetch(call.onProgress);
  const { signal } = call;
  return new ConvexHttpClient(CONVEX_URL, {
    logger: false,
    fetch: async (input, init) => {
      const response = await send(input, signal ? { ...init, signal } : init);
      facts.status = response.status;
      facts.date = response.headers?.get?.('date') ?? null;
      return response;
    },
  });
}

const SERVER_TIME_MUTATION = 'system:serverTime';

const HTTP_DATE =
  // oxlint-disable-next-line meetcal-dates/one-date-parser -- an HTTP Date header is a UTC instant in its own fixed format, not a meet's clock time
  /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), (\d{2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{4}) (\d{2}):(\d{2}):(\d{2}) GMT$/;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function serverClockMs(header: string | null): number | null {
  const match = header === null ? null : HTTP_DATE.exec(header.trim());
  if (!match) return null;
  const [, day, month, year, hours, minutes, seconds] = match;
  if (month === undefined) return null;
  const ms = Date.UTC(Number(year), MONTHS.indexOf(month), Number(day), Number(hours), Number(minutes), Number(seconds));
  return Number.isFinite(ms) ? ms + 500 : null;
}

function checkedFunctionName(fn: string): string {
  const [module, name] = fn.split(':');
  if (!module || !name) throw new Error(`invalid Convex function name ${JSON.stringify(fn)}`);
  return fn;
}

function toTransportError(call: ApiCall, error: unknown, httpStatus: number | null): unknown {
  if (error instanceof ConvexError) {
    const data: unknown = error.data;
    const status = isRecord(data) && typeof data.status === 'number' ? data.status : 400;
    const body = JSON.stringify(data ?? null);
    return new TransportRequestError(`${call.kind} ${call.path} failed with ${status}`, status, body);
  }
  const message = error instanceof Error ? error.message : String(error);
  if (call.token && (httpStatus === 401 || httpStatus === 403)) {
    return new TransportRequestError(`${call.kind} ${call.path} failed with 401`, 401, message);
  }
  if (call.token && httpStatus !== null && isConvexRefusal(httpStatus, message)) {
    return new TransportRequestError(`${call.kind} ${call.path} failed with ${httpStatus}`, httpStatus, message);
  }
  if (/\bArgumentValidationError\b/.test(message)) {
    return new TransportRequestError(`${call.kind} ${call.path} failed with 400`, 400, message);
  }
  const unreadable = error instanceof SyntaxError || error instanceof TypeError;
  const functionRan = !unreadable && httpStatus !== null && (httpStatus === 560 || (httpStatus >= 200 && httpStatus < 300));
  if (functionRan && !CONVEX_TRANSIENT_MESSAGE.test(message)) {
    return new TransportRequestError(`${call.kind} ${call.path} failed with 500`, 500, message);
  }
  return error;
}

function isConvexRefusal(status: number, responseText: string): boolean {
  if (status < 400 || status >= 500 || status === 401 || status === 403 || status === 408 || status === 429) return false;
  let body: unknown;
  try {
    body = JSON.parse(responseText);
  } catch {
    return false;
  }
  return typeof body === 'object' && body !== null && typeof (body as { code?: unknown }).code === 'string';
}

export const CONVEX_TRANSIENT_MESSAGE = /try again later|too many (?:concurrent )?requests|overloaded|temporarily unavailable/i;

function definedArgs(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) if (value !== undefined) out[key] = value;
  return out;
}

export const convexTransport: Transport = async (call) => {
  const name = checkedFunctionName(call.fn);
  const args = definedArgs(call.args);
  const facts: ResponseFacts = { status: null, date: null };
  const client = httpClient(facts, call);
  if (call.token) client.setAuth(call.token);
  try {
    if (call.kind === 'clock') {
      await client.query(makeFunctionReference<'query'>(name), args);
      return (
        serverClockMs(facts.date) ??
        (await client.mutation(makeFunctionReference<'mutation'>(SERVER_TIME_MUTATION), {}))
      );
    }
    if (call.kind === 'query') return await client.query(makeFunctionReference<'query'>(name), args);
    if (call.kind === 'action') return await client.action(makeFunctionReference<'action'>(name), args);
    return await client.mutation(makeFunctionReference<'mutation'>(name), args);
  } catch (error) {
    throw toTransportError(call, error, facts.status);
  }
};

let testTransport: Transport | null = null;
let testTransportRetriesReads = false;

async function devTransport(call: ApiCall): Promise<unknown> {
  const chaos = getChaosConfig();
  return chaos ? withDevChaos(convexTransport, chaos)(call) : convexTransport(call);
}

export function callApi(call: ApiCall): Promise<unknown> {
  if (testTransport) return testTransport(call);
  if (__DEV__) return devTransport(call);
  return convexTransport(call);
}

export type TestTransportOptions = { retryReads?: boolean };

export function setApiTransportForTests(transport: Transport | null, options: TestTransportOptions = {}): void {
  testTransport = transport;
  testTransportRetriesReads = options.retryReads === true;
}

export function retriesReads(): boolean {
  return testTransport === null || testTransportRetriesReads;
}
