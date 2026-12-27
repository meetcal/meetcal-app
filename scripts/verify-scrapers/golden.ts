import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import * as Schema from 'effect/Schema';

import { fileFormat } from '../../convex/scrapers/lib/fileFormat';
import type { Row } from './jobs';
import type { TableRows } from './memory-convex';
import { requestKey, type Exchange } from './network';

const GOLDEN_ROOT = join(import.meta.dirname, '../../convex-tests/golden/fixtures');

const Manifest = Schema.Struct({
  job: Schema.String,
  recordedAt: Schema.String,
  only: Schema.NullOr(Schema.Array(Schema.String)),
  seed: Schema.Record(Schema.String, Schema.Array(Schema.Record(Schema.String, Schema.Unknown))),
  exchanges: Schema.Array(
    Schema.Struct({ method: Schema.String, url: Schema.String, body: Schema.NullOr(Schema.String), status: Schema.Number, contentType: Schema.String, file: Schema.String }),
  ),
});
const decodeManifest = Schema.decodeUnknownSync(Schema.fromJsonString(Manifest));

export type Golden = { job: string; recordedAt: string; only: readonly string[] | null; seed: TableRows; exchanges: Exchange[] };

const extensionOf = (body: Uint8Array, contentType: string) => {
  if (fileFormat(body) === 'pdf') return 'pdf';
  if (contentType.includes('json')) return 'json';
  if (contentType.includes('html')) return 'html';
  return contentType.includes('csv') ? 'csv' : 'bin';
};

export const goldenNames = () => (existsSync(GOLDEN_ROOT) ? readdirSync(GOLDEN_ROOT).sort() : []);

export function loadGolden(name: string): Golden {
  const folder = join(GOLDEN_ROOT, name);
  const { exchanges, seed, ...manifest } = decodeManifest(readFileSync(join(folder, 'manifest.json'), 'utf8'));
  return {
    ...manifest,
    seed: Object.fromEntries(Object.entries(seed).map(([table, rows]) => [table, rows.map((row): Row => ({ ...row }))])),
    exchanges: exchanges.map(({ method, url, body, status, contentType, file }) => ({
      method,
      url,
      body,
      response: { status, contentType, body: new Uint8Array(gunzipSync(readFileSync(join(folder, file)))) },
    })),
  };
}

export function saveGolden(name: string, { exchanges, ...golden }: Golden): void {
  const folder = join(GOLDEN_ROOT, name);
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  const answered = new Map(exchanges.flatMap((exchange) => (exchange.response?.status === 200 ? [[requestKey(exchange), { ...exchange, response: exchange.response }]] : [])));
  const saved = [...answered.values()].map(({ method, url, body, response }, index) => {
    const file = `${String(index + 1).padStart(2, '0')}.${extensionOf(response.body, response.contentType)}.gz`;
    writeFileSync(join(folder, file), gzipSync(response.body, { level: 9 }));
    return { method, url, body, status: response.status, contentType: response.contentType, file };
  });
  writeFileSync(join(folder, 'manifest.json'), `${JSON.stringify({ ...golden, exchanges: saved }, null, 2)}\n`);
}
