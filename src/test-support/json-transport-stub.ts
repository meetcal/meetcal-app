import type { Revalidated } from '../../convex/lib/etag';
import type { ApiCall } from '@/lib/api/transport';
import type { PromisedTransport } from '@/test-support/promised-transport';

export type JsonResponder = (
  path: string,
  query: Record<string, string>,
) => unknown | Promise<unknown>;

function snakeCase(key: string): string {
  return key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
}

export function callQuery(call: ApiCall): Record<string, string> {
  const query: Record<string, string> = {};
  for (const [key, value] of Object.entries(call.args)) {
    if (value === undefined || key === 'ifNoneMatch' || key === 'pass') continue;
    query[snakeCase(key)] = Array.isArray(value) ? value.join(',') : String(value);
  }
  return query;
}

export function isClockCall(call: ApiCall): boolean {
  return call.kind === 'clock';
}

const TEXT_ANSWERS: ReadonlySet<string> = new Set([
  'meets:athletes',
  'results:byNames',
  'results:recent',
]);

const UNUSABLE_ETAG = '';

export function taggedAnswer(body: unknown, etag: string = UNUSABLE_ETAG): Revalidated {
  return { etag, json: JSON.stringify(body) };
}

export function encodeAnswer(call: ApiCall, body: unknown, etag?: string): unknown {
  if (call.conditional) return taggedAnswer(body, etag);
  return TEXT_ANSWERS.has(call.fn) ? { json: JSON.stringify(body) } : body;
}

export function jsonTransportStub(respond: JsonResponder): PromisedTransport {
  return async (call) => {
    if (isClockCall(call)) return Date.now();
    return encodeAnswer(call, await respond(call.path, callQuery(call)));
  };
}
