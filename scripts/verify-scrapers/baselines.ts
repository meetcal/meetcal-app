import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';

import { documentsOf } from './documents';
import { goldenNames, loadGolden } from './golden';
import type { Baseline, VerifiedJobRun } from './run';

const Saved = Schema.Struct({
  savedAt: Schema.String,
  documents: Schema.Array(Schema.Struct({ key: Schema.String, url: Schema.String, title: Schema.String, lines: Schema.Array(Schema.String) })),
});
const decodeSaved = Schema.decodeUnknownOption(Schema.fromJsonString(Saved));

const GOLDENS_WITHOUT_THE_REAL_TEXT: ReadonlySet<string> = new Set(['entries', 'meet-sync']);

const latest = (root: string) => join(root, 'latest');
const accepted = (root: string) => join(root, 'accepted');

export function saveLatest(root: string, savedAt: string, job: string, { documents }: Pick<VerifiedJobRun, 'documents'>): void {
  mkdirSync(latest(root), { recursive: true });
  writeFileSync(join(latest(root), `${job}.json`), JSON.stringify({ savedAt, documents }));
}

export function acceptLatest(root: string, jobs: readonly string[]): string[] {
  const seen = jobs.filter((job) => existsSync(join(latest(root), `${job}.json`)));
  for (const job of seen) cpSync(join(latest(root), `${job}.json`), join(accepted(root), `${job}.json`));
  return seen;
}

export async function baselineOf(root: string, job: string): Promise<Baseline | null> {
  const file = join(accepted(root), `${job}.json`);
  const saved = existsSync(file) ? Option.getOrNull(decodeSaved(readFileSync(file, 'utf8'))) : null;
  if (saved) {
    const { savedAt, documents } = saved;
    return { label: `Accepted ${savedAt.slice(0, 10)}`, documents: documents.map((document) => ({ ...document, lines: [...document.lines] })) };
  }
  if (!goldenNames().includes(job) || GOLDENS_WITHOUT_THE_REAL_TEXT.has(job)) return null;
  const golden = loadGolden(job);
  return { label: `Snapshot of ${golden.recordedAt.slice(0, 10)}`, documents: await documentsOf(golden.exchanges) };
}
