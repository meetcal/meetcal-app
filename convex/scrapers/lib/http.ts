export const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36';
const DEFAULT_TIMEOUT_MS = 30_000;

async function send(url: string, timeoutMs: number, headers: Record<string, string> = {}, post?: { body: string }): Promise<Response> {
  const method = post ? 'POST' : 'GET';
  const response = await fetch(url, {
    method,
    headers: { 'User-Agent': USER_AGENT, ...headers },
    signal: AbortSignal.timeout(timeoutMs),
    ...(post && { body: post.body }),
  });
  if (!response.ok) throw new HttpStatusError(url, response.status, method);
  return response;
}

const get = (url: string, timeoutMs: number, headers: Record<string, string> = {}) => send(url, timeoutMs, headers);

export class HttpStatusError extends Error {
  constructor(
    readonly url: string,
    readonly status: number,
    readonly method: 'GET' | 'POST' = 'GET',
  ) {
    super(`${method} ${url} failed with ${status}`);
    this.name = 'HttpStatusError';
  }
}

export async function fetchJson(url: string, { timeoutMs = DEFAULT_TIMEOUT_MS, headers = {} }: { timeoutMs?: number; headers?: Record<string, string> } = {}): Promise<unknown> {
  return (await (await get(url, timeoutMs, { accept: 'application/json', ...headers })).json()) as unknown;
}

export async function postJson(
  url: string,
  body: unknown,
  { timeoutMs = DEFAULT_TIMEOUT_MS, headers = {} }: { timeoutMs?: number; headers?: Record<string, string> } = {},
): Promise<unknown> {
  const response = await send(url, timeoutMs, { accept: 'application/json', 'content-type': 'application/json', ...headers }, { body: JSON.stringify(body) });
  return (await response.json()) as unknown;
}

export async function fetchText(url: string, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<string> {
  return await (await get(url, timeoutMs)).text();
}

export async function fetchBytes(url: string, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<Uint8Array> {
  return new Uint8Array(await (await get(url, timeoutMs)).arrayBuffer());
}

const PDF_HEADER_WINDOW = 1024;

export async function fetchPdf(url: string, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<Uint8Array> {
  const response = await get(url, timeoutMs, { accept: 'application/pdf' });
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.length, PDF_HEADER_WINDOW)).includes('%PDF-')) {
    throw new Error(`GET ${url} returned ${response.headers.get('content-type') ?? 'no content type'}, not a PDF (${bytes.length} bytes)`);
  }
  return bytes;
}

export function absoluteUrl(href: string, base: string): string {
  return new URL(href, base).toString();
}

const TRANSIENT_CODES = new Set(['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET']);

export function retryable(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === 'TimeoutError') return true;
  const cause = 'cause' in error ? error.cause : undefined;
  if (error instanceof TypeError && cause instanceof Error && 'code' in cause) {
    return TRANSIENT_CODES.has(String(cause.code));
  }
  return false;
}

export function throttledOrTransient(error: unknown): boolean {
  if (error instanceof HttpStatusError) return error.status === 429 || error.status >= 500;
  return retryable(error);
}

export type RetryPolicy = {
  attempts: number;
  delayMs: (attempt: number) => number;
  retryIf?: (error: unknown) => boolean;
};

export async function withRetries<T>(
  run: () => Promise<T>,
  { attempts, delayMs, retryIf = () => true }: RetryPolicy,
  giveUp: (error: unknown, attempts: number) => unknown = (error) => error,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (attempt >= attempts || !retryIf(error)) throw giveUp(error, attempt);
      await new Promise((resolve) => setTimeout(resolve, delayMs(attempt)));
    }
  }
}

