import type { Doc } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { readAll } from '../lib/boundedRead';
import { publishedEdition, verifiedEdition } from '../scrapers/parse/wchEditions';

const WCH_FILES_OF_ONE_KEY_MAX = 50;

export async function filesOfEvent(ctx: QueryCtx, eventId: string): Promise<Doc<'wch_result_files'>[]> {
  return await readAll(
    ctx.db.query('wch_result_files').withIndex('by_eventId', (q) => q.eq('eventId', eventId)),
    WCH_FILES_OF_ONE_KEY_MAX,
    'Weightlifting Canada result files of one event',
  );
}

export function filesWithHash(ctx: QueryCtx, contentHash: string) {
  return readAll(
    ctx.db.query('wch_result_files').withIndex('by_contentHash', (q) => q.eq('contentHash', contentHash)),
    WCH_FILES_OF_ONE_KEY_MAX,
    'Weightlifting Canada result files with the same bytes',
  );
}

export async function filesOfEdition(ctx: QueryCtx, edition: { hashes: readonly string[] }, known?: { contentHash: string; files: Doc<'wch_result_files'>[] }) {
  const files: Doc<'wch_result_files'>[] = [];
  for (const hash of edition.hashes) {
    const sources = hash === known?.contentHash ? known.files : await filesWithHash(ctx, hash);
    for (const source of sources) if (source.eventId && (source.status === 'stored' || source.results.length)) files.push(source);
  }
  return files;
}

export async function storedEdition(ctx: QueryCtx, contentHash: string, identity: { meet: string | null; date: string | null } | null, sameBytes?: Doc<'wch_result_files'>[]) {
  const verified = verifiedEdition(contentHash);
  const edition = verified ?? (identity?.meet && identity.date ? publishedEdition(identity.meet, identity.date) : null);
  if (!edition) return null;
  const files = await filesOfEdition(ctx, edition, sameBytes && { contentHash, files: sameBytes });
  if (new Set(files.map((source) => source.eventId)).size > 1) throw new Error('verified edition spans multiple Canadian event IDs');
  const pending = files.find((source) => source.meet !== edition.title || source.date !== edition.date);
  if (pending && !verified) throw new Error('a Canadian title or date correction requires verified file contents');
  return pending ?? files[0] ?? null;
}
