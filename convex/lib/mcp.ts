import * as Effect from 'effect/Effect';

import { computing, type AttemptFailed } from './effects';
import { isRecord } from './json';

const LEGACY = ['2025-11-25', '2025-06-18', '2025-03-26'];
const CURRENT = '2026-07-28';
const VERSION_KEY = 'io.modelcontextprotocol/protocolVersion';
const NO_WORKER_VERSION = 'unknown';

export const workerVersion = (): string => process.env.MCP_WORKER_VERSION ?? NO_WORKER_VERSION;

const serverInfo = () => ({ name: 'meetcal', title: 'MeetCal', version: workerVersion() });
const CAPABILITIES = { tools: {} };
export type ReportAnswer = { ok: boolean; text: string; warning?: string };
type Run = (call: string) => Effect.Effect<ReportAnswer, AttemptFailed>;

export function rpcError(id: unknown, code: number, message: string, status = 400) {
  return { status, body: { jsonrpc: '2.0', id, error: { code, message } } };
}

function unsupported(id: unknown, requested: string) {
  const data = { supported: [CURRENT, ...LEGACY], requested };
  const error = { code: -32022, message: 'Unsupported protocol version', data };
  return { status: 400, body: { jsonrpc: '2.0', id, error } };
}

function report({ text, ok, warning }: ReportAnswer, format: unknown) {
  const content = [{ type: 'text', text }];
  if (!ok) return { content, isError: true };
  if (warning) content.push({ type: 'text', text: warning });
  if (format === 'table' || format === 'csv') return { content };
  const data: unknown = JSON.parse(text);
  if (!Array.isArray(data) && !isRecord(data)) throw new Error('Invalid report');
  return { content, structuredContent: Array.isArray(data) ? { rows: data } : data };
}

export const answer = Effect.fnUntraced(function* (message: unknown, headers: Headers, run: Run) {
  if (!isRecord(message) || message.jsonrpc !== '2.0') return rpcError(null, -32600, 'Expected a JSON-RPC 2.0 message');
  if (!('id' in message) || 'result' in message || 'error' in message) {
    if (typeof message.method === 'string' || 'result' in message || 'error' in message) return { status: 202, body: null };
  }
  const { id, method, params = {} } = message;
  if ((typeof id !== 'string' && typeof id !== 'number') || typeof method !== 'string') return rpcError(null, -32600, 'Invalid request');
  if (!isRecord(params)) return rpcError(id, -32602, 'Expected an object for params');
  const header = headers.get('MCP-Protocol-Version');
  const version = isRecord(params._meta) ? params._meta[VERSION_KEY] : undefined;
  const modern = version !== undefined || header === CURRENT;
  if (modern) {
    if (
      header !== version ||
      headers.get('Mcp-Method') !== method ||
      (method === 'tools/call' && headers.get('Mcp-Name') !== params.name)
    ) {
      return rpcError(id, -32020, 'MCP headers must match the request');
    }
    if (typeof version !== 'string') return rpcError(id, -32602, 'Expected a protocol version');
    if (version !== CURRENT) return unsupported(id, version);
  } else if (header && !LEGACY.includes(header)) return unsupported(id, header);
  const success = (result: object) => ({
    status: 200,
    body: { jsonrpc: '2.0', id, result: modern ? { resultType: 'complete', ...result } : result },
  });
  if (method === 'initialize' && !modern) {
    const protocolVersion = LEGACY.find((value) => value === params.protocolVersion) ?? LEGACY[0];
    return success({ protocolVersion, capabilities: CAPABILITIES, serverInfo: serverInfo() });
  }
  if (method === 'server/discover' && modern) {
    return success({ supportedVersions: [CURRENT], capabilities: CAPABILITIES, _meta: { 'io.modelcontextprotocol/serverInfo': serverInfo() } });
  }
  if (method === 'ping') return success({});
  if (method === 'tools/list') {
    const result = yield* run('{}');
    if (result.ok) {
      const catalog = yield* computing((): unknown => JSON.parse(result.text));
      if (isRecord(catalog) && Array.isArray(catalog.tools)) return success({ tools: catalog.tools });
    }
    return rpcError(id, -32603, 'Tool catalog unavailable', 503);
  }
  if (method !== 'tools/call') return rpcError(id, -32601, 'Unknown method', 404);
  const { name, arguments: args = {} } = params;
  if (typeof name !== 'string' || !name || !isRecord(args)) return rpcError(id, -32602, 'Expected a tool name and arguments object');
  const result = yield* run(JSON.stringify({ name, arguments: args }));
  return success(yield* computing(() => report(result, args.format)));
});
