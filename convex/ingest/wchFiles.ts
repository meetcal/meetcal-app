import type { Doc } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { readAll } from '../lib/boundedRead';
import { verifiedEdition } from '../scrapers/parse/wchEditions';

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

export async function filesOfEdition(ctx: QueryCtx, contentHash: string, sameBytes?: Doc<'wch_result_files'>[]) {
  const edition = verifiedEdition(contentHash);
  const files: Doc<'wch_result_files'>[] = [];
  if (!edition || edition.hashes.length < 2) return files;
  for (const hash of edition.hashes) {
    const sources = hash === contentHash && sameBytes ? sameBytes : await filesWithHash(ctx, hash);
    for (const source of sources) if (source.eventId && (source.status === 'stored' || source.results.length)) files.push(source);
  }
  return files;
}

export async function storedEdition(ctx: QueryCtx, contentHash: string, sameBytes?: Doc<'wch_result_files'>[]) {
  const files = await filesOfEdition(ctx, contentHash, sameBytes);
  if (new Set(files.map((source) => source.eventId)).size > 1) throw new Error('verified edition spans multiple Canadian event IDs');
  const edition = verifiedEdition(contentHash);
  return files.find((source) => source.meet !== edition?.title || source.date !== edition.date) ?? files[0] ?? null;
}
