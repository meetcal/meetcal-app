import type { ApiCall, Transport } from '@/lib/api/transport';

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
  'meets:athletesSessions',
  'results:byNames',
  'results:recent',
]);

export function jsonTransportStub(respond: JsonResponder): Transport {
  return async (call) => {
    if (isClockCall(call)) return Date.now();
    const body = await respond(call.path, callQuery(call));
    if ('cursor' in call.args) return { json: JSON.stringify(body), cursor: 'end', isDone: true };
    if (call.conditional || TEXT_ANSWERS.has(call.fn)) return { json: JSON.stringify(body) };
    return body;
  };
}
