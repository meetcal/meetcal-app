import { isListOf, isStringList, parsedAs } from './json';
import { VIEW_CHUNKS_MAX, VIEW_HEADERS_MAX, readAll } from './boundedRead';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { etagOf } from './etag';
import { athleteChangeAffects, meetKey, viewDependencies, type HintId, type ViewDependencies } from './viewKeys';

export const SOURCE_TABLES = [
  'meets',
  'session_schedule',
  'athletes',
  'lifting_results',
  'records',
  'standards',
  'qualifying_totals',
  'intl_rankings',
  'wso_records',
] as const;
export type SourceTable = (typeof SOURCE_TABLES)[number];

export type SourceVersion = { table: string; version: number };

const MAX_CHUNK_CHARS = 700 * 1024;

export const MAX_CHUNK_BYTES = 1_000_000;

function utf8Width(text: string, i: number, end: number): number {
  const code = text.charCodeAt(i);
  if (code < 0x80) return 1;
  if (code < 0x800) return 2;
  if (code >= 0xd800 && code <= 0xdbff && i + 1 < end) {
    const next = text.charCodeAt(i + 1);
    if (next >= 0xdc00 && next <= 0xdfff) return 4;
  }
  return 3;
}

export function utf8Length(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; ) {
    const width = utf8Width(text, i, text.length);
    bytes += width;
    i += width === 4 ? 2 : 1;
  }
  return bytes;
}

export function jsonChunks(items: readonly unknown[]): string[] {
  const chunks: string[] = [];
  let current: string[] = [];
  let chars = 2;
  let bytes = 2;
  for (const item of items) {
    const text = JSON.stringify(item) ?? 'null';
    const itemBytes = utf8Length(text);
    if (
      current.length > 0 &&
      (chars + text.length + 1 > MAX_CHUNK_CHARS || bytes + 1 + itemBytes > MAX_CHUNK_BYTES)
    ) {
      chunks.push(`[${current.join(',')}]`);
      current = [];
      chars = 2;
      bytes = 2;
    }
    bytes += (current.length > 0 ? 1 : 0) + itemBytes;
    current.push(text);
    chars += text.length + 1;
  }
  chunks.push(`[${current.join(',')}]`);
  return chunks;
}

export function joinJsonChunks(chunks: readonly string[]): string {
  const [only] = chunks;
  if (chunks.length === 1 && only !== undefined) return only;
  const inner = chunks.map((chunk) => chunk.slice(1, -1)).filter((part) => part.length > 0);
  return `[${inner.join(',')}]`;
}

export function textChunks(text: string): string[] {
  const chunks: string[] = [];
  for (let i = 0; i < text.length; ) {
    let end = Math.min(i + MAX_CHUNK_CHARS, text.length);
    if (end < text.length && /[\uD800-\uDBFF]/.test(text.charAt(end - 1))) end -= 1;
    let bytes = 0;
    let cut = i;
    while (cut < end) {
      const width = utf8Width(text, cut, end);
      if (bytes + width > MAX_CHUNK_BYTES) break;
      bytes += width;
      cut += width === 4 ? 2 : 1;
    }
    chunks.push(text.slice(i, cut));
    i = cut;
  }
  return chunks.length > 0 ? chunks : [''];
}

async function versionOf(ctx: QueryCtx, table: string): Promise<number> {
  const row = await ctx.db
    .query('data_versions')
    .withIndex('by_table', (q) => q.eq('table', table))
    .unique();
  return row?.version ?? 0;
}

export async function snapshotVersions(ctx: QueryCtx, tables: readonly SourceTable[]): Promise<SourceVersion[]> {
  return await Promise.all(tables.map(async (table) => ({ table, version: await versionOf(ctx, table) })));
}

export async function bumpVersion(ctx: MutationCtx, table: SourceTable): Promise<number> {
  const row = await ctx.db
    .query('data_versions')
    .withIndex('by_table', (q) => q.eq('table', table))
    .unique();
  const version = (row?.version ?? 0) + 1;
  if (row) await ctx.db.patch(row._id, { version });
  else await ctx.db.insert('data_versions', { table, version });
  return version;
}

export type FreshView = {
  etag: string;
  meta: string | undefined;
  json: () => Promise<string>;
  items: <Item>(isItem: (item: unknown) => item is Item) => Promise<Item[]>;
  text: () => Promise<string>;
};

export async function viewHeader(ctx: QueryCtx, key: string) {
  return await ctx.db
    .query('views')
    .withIndex('by_key', (q) => q.eq('key', key))
    .unique();
}

async function readChunks(ctx: QueryCtx, key: string, chunkCount: number): Promise<string[]> {
  const chunks = await readAll(
    ctx.db
      .query('view_chunks')
      .withIndex('by_key_index', (q) => q.eq('key', key).lt('index', chunkCount)),
    VIEW_CHUNKS_MAX,
    'chunks of one view',
  );
  return chunks.map((chunk) => chunk.text);
}

function freshView(ctx: QueryCtx, key: string, header: { etag: string; meta?: string; chunk_count: number }): FreshView {
  let chunks: Promise<string[]> | null = null;
  const read = () => (chunks ??= readChunks(ctx, key, header.chunk_count));
  const json = async () => joinJsonChunks(await read());
  return {
    etag: header.etag,
    meta: header.meta,
    json,
    items: async (isItem) => parsedAs(await json(), isListOf(isItem), `view ${key}`),
    text: async () => (await read()).join(''),
  };
}

export const ROSTER_KEYS_LOOKED_UP = 1500;
const ROSTER_LOOKUP_BATCH = 250;
const MAX_ATHLETE_HINTS_CHECKED = 200;

async function hintPending(ctx: QueryCtx, { kind, key }: HintId): Promise<boolean> {
  const hint = await ctx.db
    .query('view_hints')
    .withIndex('by_kind_key', (q) => q.eq('kind', kind).eq('key', key))
    .first();
  return hint !== null;
}

async function rosterChangePending(
  ctx: QueryCtx,
  { meet, part }: NonNullable<ViewDependencies['roster']>,
  meta: string | undefined,
): Promise<boolean> {
  const roster = parsedAs((await readViewJsonAnyAge(ctx, meetKey(meet, 'keys'))) ?? '[]', isStringList, `the roster keys of ${meet}`);
  if (roster.length <= ROSTER_KEYS_LOOKED_UP) {
    for (let i = 0; i < roster.length; i += ROSTER_LOOKUP_BATCH) {
      const hints = await Promise.all(
        roster.slice(i, i + ROSTER_LOOKUP_BATCH).map((key) =>
          ctx.db
            .query('view_hints')
            .withIndex('by_kind_key', (q) => q.eq('kind', 'athlete').eq('key', key))
            .first(),
        ),
      );
      if (hints.some((hint) => hint !== null && athleteChangeAffects(part, hint.since, meta))) return true;
    }
    return false;
  }
  const pending = await ctx.db
    .query('view_hints')
    .withIndex('by_kind_key', (q) => q.eq('kind', 'athlete'))
    .take(MAX_ATHLETE_HINTS_CHECKED + 1);
  if (pending.length > MAX_ATHLETE_HINTS_CHECKED) return true;
  const keys = new Set(roster);
  return pending.some((hint) => keys.has(hint.key) && athleteChangeAffects(part, hint.since, meta));
}

export async function readFreshView(ctx: QueryCtx, key: string): Promise<FreshView | null> {
  const dependencies = viewDependencies(key);
  if (dependencies === null) return null;
  const [header, pending] = await Promise.all([
    viewHeader(ctx, key),
    Promise.all(dependencies.hints.map((hint) => hintPending(ctx, hint))),
  ]);
  if (!header?.sources || pending.some(Boolean)) return null;
  if (dependencies.roster && (await rosterChangePending(ctx, dependencies.roster, header.meta))) return null;
  return freshView(ctx, key, header);
}

export async function readViewAnyAge(ctx: QueryCtx, key: string): Promise<FreshView | null> {
  const header = await viewHeader(ctx, key);
  return header ? freshView(ctx, key, header) : null;
}

export async function readViewJsonAnyAge(ctx: QueryCtx, key: string): Promise<string | null> {
  const header = await viewHeader(ctx, key);
  return header ? joinJsonChunks(await readChunks(ctx, key, header.chunk_count)) : null;
}

export async function readViewTextAnyAge(ctx: QueryCtx, key: string): Promise<string | null> {
  const header = await viewHeader(ctx, key);
  return header ? (await readChunks(ctx, key, header.chunk_count)).join('') : null;
}

export async function writeView(
  ctx: MutationCtx,
  key: string,
  chunks: readonly string[],
  sources: readonly SourceVersion[],
  options: { meta?: string; text?: boolean } = {},
): Promise<{ etag: string; chunk_count: number }> {
  const whole = options.text ? chunks.join('') : joinJsonChunks(chunks);
  const etag = etagOf(whole);
  const existing = await viewHeader(ctx, key);
  const header = {
    key,
    etag,
    chunk_count: chunks.length,
    built_at: Date.now(),
    sources: [...sources],
    meta: options.meta,
  };
  if (existing && existing.etag === etag && existing.meta === options.meta && existing.chunk_count === chunks.length) {
    await ctx.db.patch(existing._id, { sources: header.sources, built_at: header.built_at });
    return header;
  }
  const oldChunks = await readAll(
    ctx.db
      .query('view_chunks')
      .withIndex('by_key_index', (q) => q.eq('key', key)),
    VIEW_CHUNKS_MAX,
    'chunks of one view',
  );
  await Promise.all(oldChunks.map((chunk) => ctx.db.delete(chunk._id)));
  await Promise.all(chunks.map((text, index) => ctx.db.insert('view_chunks', { key, index, text })));
  if (existing) await ctx.db.replace(existing._id, header);
  else await ctx.db.insert('views', header);
  return header;
}

export async function deleteHeaderAndChunks(ctx: MutationCtx, header: { _id: Id<'views'>; key: string }): Promise<void> {
  const chunks = await readAll(
    ctx.db
      .query('view_chunks')
      .withIndex('by_key_index', (q) => q.eq('key', header.key)),
    VIEW_CHUNKS_MAX,
    'chunks of one view',
  );
  for (const chunk of chunks) await ctx.db.delete(chunk._id);
  await ctx.db.delete(header._id);
}

export async function viewHeadersWithPrefix(ctx: QueryCtx, prefix: string): Promise<Doc<'views'>[]> {
  return await readAll(
    ctx.db
      .query('views')
      .withIndex('by_key', (q) => q.gte('key', prefix).lt('key', `${prefix}\uffff`)),
    VIEW_HEADERS_MAX,
    'views',
  );
}

export async function viewChunksWithPrefix(ctx: QueryCtx, prefix: string): Promise<Doc<'view_chunks'>[]> {
  return await readAll(
    ctx.db
      .query('view_chunks')
      .withIndex('by_key_index', (q) => q.gte('key', prefix).lt('key', `${prefix}\uffff`)),
    VIEW_CHUNKS_MAX,
    'chunks of the views under one prefix',
  );
}

export async function deleteViewsWithPrefix(ctx: MutationCtx, prefix: string, kept: ReadonlySet<string> = new Set()): Promise<number> {
  const unwanted = (await viewHeadersWithPrefix(ctx, prefix)).filter((header) => !kept.has(header.key));
  for (const header of unwanted) await deleteHeaderAndChunks(ctx, header);
  return unwanted.length;
}

export async function viewKeysWithPrefix(ctx: QueryCtx, prefix: string): Promise<string[]> {
  return (await viewHeadersWithPrefix(ctx, prefix)).map((header) => header.key);
}
