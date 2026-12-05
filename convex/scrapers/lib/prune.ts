import { errorMessage } from '../../lib/errors';

type Prune = (options: { allowShrink: boolean; dryRun: boolean }) => Promise<{ deleted: string[] }>;

export async function previewPrune(prune: Prune, allowShrink: boolean): Promise<{ deleted: string[]; pruneRefused?: string }> {
  const { deleted } = await prune({ allowShrink: true, dryRun: true });
  try {
    await prune({ allowShrink, dryRun: true });
    return { deleted };
  } catch (error) {
    return { deleted, pruneRefused: errorMessage(error) };
  }
}

export async function writeThenPrune<T>(prune: Prune, allowShrink: boolean, write: () => Promise<T>): Promise<{ written: T; deleted: string[] }> {
  await prune({ allowShrink, dryRun: true });
  const written = await write();
  const { deleted } = await prune({ allowShrink, dryRun: false });
  return { written, deleted };
}
