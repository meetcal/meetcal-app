import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';

import type { AthleteMeetResult } from '@/data/types/athletes';
import { normalizeAthleteName } from '@/lib/athletes';
import { allStorageKeys, decoding, logged, loggedAs, removeStored, storedText } from '@/lib/device-storage';
import { caught, type Caught } from '@/lib/effects';
import { readOldFormat } from '@/lib/old-formats';
import { Buffer } from 'buffer';
import { deflate, inflate } from 'pako';
import { removeAllStored, storedTexts, storeTexts } from './storage-batches';
import { LIFTING_RESULTS_CHUNK_MARKER, LIFTING_RESULTS_KEY_PREFIX } from './offline-storage-keys';

const LIFTING_RESULTS_CHUNK_SIZE = 180_000;
const HISTORY_READ_BATCH = 8;

const MAX_LIFTING_RESULTS_CHUNKS = 256;

const LIFTING_RESULTS_FORMAT = 'deflate-base64-chunks-v1';

class ResultsUnencodable extends Data.TaggedError('ResultsUnencodable')<Caught> {}

class ResultsNotStored extends Data.TaggedError('ResultsNotStored')<{ message: string }> {
  override readonly name = 'Error';
}

interface LiftingResultsManifest {
  format: typeof LIFTING_RESULTS_FORMAT;
  chunks: number;
  generation?: number;
  meetNames?: string[];
}

function getLiftingResultsChunkKey(
  baseKey: string,
  index: number,
  generation = 0,
): string {
  return generation === 0
    ? `${baseKey}${LIFTING_RESULTS_CHUNK_MARKER}${index}`
    : `${baseKey}${LIFTING_RESULTS_CHUNK_MARKER}${index}_g${generation}`;
}

function getManifestChunkKeys(baseKey: string, manifest: LiftingResultsManifest): string[] {
  const generation = manifest.generation ?? 0;
  return Array.from({ length: manifest.chunks }, (_, index) =>
    getLiftingResultsChunkKey(baseKey, index, generation),
  );
}

function isLiftingResultsManifest(value: unknown): value is LiftingResultsManifest {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as { format?: unknown; chunks?: unknown; generation?: unknown };
  return (
    candidate.format === LIFTING_RESULTS_FORMAT &&
    isBoundedChunkCount(candidate.chunks) &&
    (candidate.generation === undefined || isChunkGeneration(candidate.generation))
  );
}

function isChunkGeneration(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function parseLiftingResultsManifest(payload: string | null): LiftingResultsManifest | null {
  if (!payload) return null;
  try {
    const parsed: unknown = JSON.parse(payload);
    return isLiftingResultsManifest(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isBoundedChunkCount(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= MAX_LIFTING_RESULTS_CHUNKS
  );
}

function isCachedLiftResult(value: unknown): value is AthleteMeetResult {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as { name?: unknown }).name === 'string'
  );
}

export function toCachedLiftResults(rows: readonly unknown[]): AthleteMeetResult[] {
  const valid = rows.filter(isCachedLiftResult);
  if (valid.length !== rows.length) {
    console.warn(
      `Dropped ${rows.length - valid.length} malformed cached lifting result rows`,
    );
  }
  return readOldFormat('resultRowsWithId', () => valid.map(withoutTheIdOlderBuildsStored));
}

function withoutTheIdOlderBuildsStored(row: AthleteMeetResult): AthleteMeetResult {
  if (!('id' in row)) return row;
  const { id: _storedByOlderBuilds, ...current } = row as AthleteMeetResult & { id?: unknown };
  return current;
}

function splitIntoChunks(value: string, chunkSize: number): string[] {
  const chunks: string[] = [];
  for (let i = 0; i < value.length; i += chunkSize) {
    chunks.push(value.slice(i, i + chunkSize));
  }
  return chunks;
}

function encodeLiftingResults(results: AthleteMeetResult[]): string {
  const json = JSON.stringify(results);
  const compressed = deflate(json);
  return Buffer.from(compressed).toString('base64');
}

function decodeLiftingResults(encoded: string): AthleteMeetResult[] {
  const bytes = Buffer.from(encoded, 'base64');
  const inflated = inflate(bytes);
  const json = Buffer.from(inflated).toString();
  const parsed: unknown = JSON.parse(json);
  if (!Array.isArray(parsed)) {
    throw new Error('Cached lifting results payload was not an array');
  }
  return toCachedLiftResults(parsed);
}

function meetLacks(wanted: ReadonlySet<string>, meetNames: unknown): boolean {
  return Array.isArray(meetNames) && meetNames.length > 0 && meetNames.every((name) => typeof name === 'string' && !wanted.has(name));
}

export const liftingResultsCleared = Effect.fnUntraced(function* (liftingResultsKey: string) {
  const current = yield* storedText(liftingResultsKey);
  if (!current) return;
  const manifest = parseLiftingResultsManifest(current);
  if (manifest) yield* removeAllStored([liftingResultsKey, ...getManifestChunkKeys(liftingResultsKey, manifest)]);
  else yield* removeStored(liftingResultsKey);
});

type HistoryBatch = { payloads: ReadonlyMap<string, string | null>; chunks: ReadonlyMap<string, string | null> };

const payloadRead = Effect.fnUntraced(function* (
  liftingResultsKey: string,
  payload: string,
  wanted?: ReadonlySet<string>,
  prefetched?: HistoryBatch['chunks'],
) {
  const parsed = yield* decoding((): unknown => JSON.parse(payload));
  if (Array.isArray(parsed)) return yield* decoding(() => toCachedLiftResults(parsed));
  if (!isLiftingResultsManifest(parsed) || parsed.chunks <= 0) return [];
  if (wanted && meetLacks(wanted, parsed.meetNames)) return [];

  const chunkKeys = getManifestChunkKeys(liftingResultsKey, parsed);
  const chunkEntries = prefetched && parsed.chunks === 1 ? prefetched : yield* storedTexts(chunkKeys);
  const chunkValues = chunkKeys.map((key) => chunkEntries.get(key) ?? '');
  return yield* decoding(() => {
    if (chunkValues.some((value) => value.length === 0)) throw new Error('Stored lifting results have lost a chunk');
    return decodeLiftingResults(chunkValues.join(''));
  });
});

export const readableLiftingResults = Effect.fnUntraced(function* (liftingResultsKey: string) {
  const payload = yield* storedText(liftingResultsKey);
  return payload ? yield* payloadRead(liftingResultsKey, payload) : [];
});

export const storedLiftingResults = Effect.fnUntraced(function* (liftingResultsKey: string, wanted?: ReadonlySet<string>, batch?: HistoryBatch) {
  const payload = batch ? batch.payloads.get(liftingResultsKey) : yield* storedText(liftingResultsKey);
  if (!payload) return [];
  return yield* payloadRead(liftingResultsKey, payload, wanted, batch?.chunks).pipe(
    Effect.catch(loggedAs<AthleteMeetResult[]>([], 'Error reading stored lifting results:')),
  );
});

const historyBatch = Effect.fnUntraced(function* (keys: string[]) {
  const payloads = yield* storedTexts(keys);
  const chunkKeys = keys.flatMap((key) => {
    const manifest = parseLiftingResultsManifest(payloads.get(key) ?? null);
    return manifest?.chunks === 1 ? getManifestChunkKeys(key, manifest) : [];
  });
  return { payloads, chunks: yield* storedTexts(chunkKeys) };
});

export const storedHistories = Effect.fnUntraced(function* (keys: string[], message: string) {
  const histories = new Map<string, AthleteMeetResult[] | null>();
  for (let start = 0; start < keys.length; start += HISTORY_READ_BATCH) {
    const slice = keys.slice(start, start + HISTORY_READ_BATCH);
    const batch = slice.length > 1 ? yield* historyBatch(slice).pipe(Effect.catch(loggedAs(undefined, message))) : undefined;
    for (const key of slice) {
      const rows = yield* storedLiftingResults(key, undefined, batch).pipe(Effect.catch(loggedAs(null, message)));
      histories.set(key, rows);
    }
    if (start + slice.length < keys.length) yield* Effect.yieldNow;
  }
  return histories;
});

export type LiftingResultsWrite = {
  key: string;
  results: AthleteMeetResult[];
};

type PreviousLiftingResults =
  | { kind: 'absent' }
  | { kind: 'kept'; payload: string }
  | { kind: 'unverified'; payload: string };

type PlannedLiftingResultsWrite = {
  key: string;
  previous: PreviousLiftingResults;
  previousChunkKeys: string[];
  chunkKeys: string[];
  chunks: string[];
  manifestPayload: string;
};

type ListedLiftingResultsChunks = { chunkKeys: string[]; generations: Set<number> };

function listLiftingResultsChunks(
  storageKeys: readonly string[],
  baseKeys: readonly string[],
): Map<string, ListedLiftingResultsChunks> {
  const listed = new Map<string, ListedLiftingResultsChunks>(
    baseKeys.map((baseKey) => [baseKey, { chunkKeys: [], generations: new Set() }]),
  );
  for (const key of storageKeys) {
    const chunkAt = key.lastIndexOf(LIFTING_RESULTS_CHUNK_MARKER);
    if (chunkAt === -1) continue;
    const entry = listed.get(key.slice(0, chunkAt));
    const match = /^\d+(?:_g(\d+))?$/.exec(key.slice(chunkAt + LIFTING_RESULTS_CHUNK_MARKER.length));
    if (!entry || !match) continue;
    const generation = match[1] === undefined ? 0 : Number(match[1]);
    if (!isChunkGeneration(generation)) continue;
    entry.chunkKeys.push(key);
    entry.generations.add(generation);
  }
  return listed;
}

function isStoredChunk(value: string | null | undefined): boolean {
  return typeof value === 'string' && /^[A-Za-z0-9+/]+=*$/.test(value);
}

const DECODES_PER_PAUSE = 25;

const decodedThisRun = new Map<string, string>();

const storedSizes = (manifest: string, chunks: readonly (string | null | undefined)[]) =>
  [manifest, ...chunks.map((chunk) => chunk?.length)].join('|');

export const storedResultKeys = Effect.fnUntraced(function* (keys: string[]) {
  const found = new Set<string>();
  const manifests = new Map<string, { raw: string; parts: string[] }>();
  for (const [key, raw] of yield* storedTexts(keys)) {
    if (!raw) continue;
    const manifest = parseLiftingResultsManifest(raw);
    if (manifest && manifest.chunks > 0) manifests.set(key, { raw, parts: getManifestChunkKeys(key, manifest) });
    else if (raw.startsWith('[')) {
      const valid = yield* decoding(() => {
        const rows: unknown = JSON.parse(raw);
        return Array.isArray(rows) && rows.every(isCachedLiftResult);
      }).pipe(Effect.catch(() => Effect.succeed(false)));
      if (valid) found.add(key);
    }
  }
  const chunks = yield* storedTexts(Array.from(manifests.values()).flatMap(({ parts }) => parts));
  let decodes = 0;
  for (const [key, { raw, parts }] of manifests) {
    const values = parts.map((part) => chunks.get(part));
    if (!values.every(isStoredChunk)) continue;
    const sizes = storedSizes(raw, values);
    if (decodedThisRun.get(key) === sizes) {
      found.add(key);
      continue;
    }
    decodes += 1;
    if (decodes % DECODES_PER_PAUSE === 0) yield* Effect.sleep(0);
    const valid = yield* decoding(() => decodeLiftingResults(values.join(''))).pipe(
      Effect.as(true),
      Effect.catch(() => Effect.succeed(false)),
    );
    if (!valid) continue;
    decodedThisRun.set(key, sizes);
    found.add(key);
  }
  return found;
});

function nextChunkGeneration(taken: ReadonlySet<number>): number {
  let highest = -1;
  for (const generation of taken) highest = Math.max(highest, generation);
  if (isChunkGeneration(highest + 1)) return highest + 1;
  let generation = 1;
  while (taken.has(generation)) generation += 1;
  return generation;
}

const encoded = (results: AthleteMeetResult[]) =>
  Effect.try({ try: () => encodeLiftingResults(results), catch: (cause) => new ResultsUnencodable(caught(cause)) });

function meetNamesIn({ key, results }: LiftingResultsWrite): string[] | undefined {
  if (!key.startsWith(LIFTING_RESULTS_KEY_PREFIX) || !results.every(isCachedLiftResult)) return undefined;
  return [...new Set(results.map((row) => normalizeAthleteName(row.name)))];
}

export const liftingResultsStored = Effect.fnUntraced(function* (writes: readonly LiftingResultsWrite[]) {
  if (writes.length === 0) return 0;
  const keys = writes.map((write) => write.key);
  const previousPayloads = yield* storedTexts(keys);

  const encodedByKey = new Map<string, string>();
  const previousManifests = new Map<string, LiftingResultsManifest>();
  const previousChunkKeys: string[] = [];
  const unverifiedKeys: string[] = [];
  for (const write of writes) {
    encodedByKey.set(write.key, yield* encoded(write.results));
    const payload = previousPayloads.get(write.key) ?? null;
    const previous = parseLiftingResultsManifest(payload);
    if (previous) {
      previousManifests.set(write.key, previous);
      previousChunkKeys.push(...getManifestChunkKeys(write.key, previous));
    } else if (payload !== null) {
      unverifiedKeys.push(write.key);
    }
  }
  const listedChunks =
    unverifiedKeys.length > 0
      ? listLiftingResultsChunks(yield* allStorageKeys, unverifiedKeys)
      : new Map<string, ListedLiftingResultsChunks>();
  for (const listed of listedChunks.values()) previousChunkKeys.push(...listed.chunkKeys);

  const previousChunks = yield* storedTexts(previousChunkKeys);
  const planned: PlannedLiftingResultsWrite[] = [];
  for (const write of writes) {
    const payload = encodedByKey.get(write.key) ?? '';
    const previous = previousManifests.get(write.key) ?? null;
    const listed = listedChunks.get(write.key);
    const oldChunkKeys = previous
      ? getManifestChunkKeys(write.key, previous)
      : (listed?.chunkKeys ?? []).filter((chunkKey) => isStoredChunk(previousChunks.get(chunkKey)));
    const meetNames = meetNamesIn(write);
    if (previous && (!meetNames || previous.meetNames)) {
      const oldChunks = oldChunkKeys.map((chunkKey) => previousChunks.get(chunkKey));
      if (oldChunks.every((chunk) => typeof chunk === 'string') && oldChunks.join('') === payload) {
        continue;
      }
    }
    const chunks = splitIntoChunks(payload, LIFTING_RESULTS_CHUNK_SIZE);
    if (chunks.length > MAX_LIFTING_RESULTS_CHUNKS) {
      return yield* new ResultsNotStored({
        message: `Lifting results for ${write.key} need ${chunks.length} chunks (max ${MAX_LIFTING_RESULTS_CHUNKS})`,
      });
    }
    const generation = nextChunkGeneration(
      previous ? new Set([previous.generation ?? 0]) : (listed?.generations ?? new Set()),
    );
    const manifest: LiftingResultsManifest = {
      format: LIFTING_RESULTS_FORMAT,
      chunks: chunks.length,
      ...(generation > 0 ? { generation } : {}),
      ...(meetNames ? { meetNames } : {}),
    };
    planned.push({
      key: write.key,
      previous: previous
        ? { kind: 'kept', payload: previousPayloads.get(write.key) ?? '' }
        : listed
          ? { kind: 'unverified', payload: previousPayloads.get(write.key) ?? '' }
          : { kind: 'absent' },
      previousChunkKeys: oldChunkKeys,
      chunkKeys: chunks.map((_, index) =>
        getLiftingResultsChunkKey(write.key, index, generation),
      ),
      chunks,
      manifestPayload: JSON.stringify(manifest),
    });
  }
  if (planned.length === 0) return 0;

  const pairs: [string, string][] = [];
  for (const plan of planned) {
    plan.chunkKeys.forEach((chunkKey, index) => {
      const chunk = plan.chunks[index];
      if (chunk !== undefined) pairs.push([chunkKey, chunk]);
    });
  }
  for (const plan of planned) {
    pairs.push([plan.key, plan.manifestPayload]);
  }

  yield* storeTexts(pairs).pipe(
    Effect.andThen(checkedAsStored(planned)),
    Effect.tapError(() => previousManifestsRestored(planned)),
  );

  const currentChunkKeys = new Set(planned.flatMap((plan) => plan.chunkKeys));
  yield* removeAllStored(
    planned.flatMap((plan) =>
      plan.previousChunkKeys.filter((chunkKey) => !currentChunkKeys.has(chunkKey)),
    ),
  );
  return planned.length;
});

const checkedAsStored = Effect.fnUntraced(function* (planned: readonly PlannedLiftingResultsWrite[]) {
  const stored = yield* storedTexts(planned.flatMap((plan) => [...plan.chunkKeys, plan.key]));
  for (const plan of planned) {
    const missingChunk = plan.chunkKeys.findIndex((chunkKey, index) => stored.get(chunkKey) !== plan.chunks[index]);
    if (missingChunk !== -1) return yield* new ResultsNotStored({ message: `Chunk ${missingChunk} failed to persist for ${plan.key}` });
    if (stored.get(plan.key) !== plan.manifestPayload) return yield* new ResultsNotStored({ message: `Manifest failed to persist for ${plan.key}` });
    decodedThisRun.set(plan.key, storedSizes(plan.manifestPayload, plan.chunks));
  }
});

const previousManifestsRestored = Effect.fnUntraced(function* (planned: readonly PlannedLiftingResultsWrite[]) {
  const restore: [string, string][] = [];
  const remove: string[] = [];
  for (const plan of planned) {
    if (plan.previous.kind === 'kept') restore.push([plan.key, plan.previous.payload]);
    else if (plan.previous.kind === 'absent') remove.push(plan.key);
  }
  yield* storeTexts(restore).pipe(
    Effect.andThen(removeAllStored(remove)),
    Effect.catch(logged('Could not restore previous lifting results manifests:')),
  );
  yield* unverifiedRewritesToUndo(planned).pipe(
    Effect.flatMap(storeTexts),
    Effect.catch(logged('Could not restore previous lifting results payloads:')),
  );
});

const unverifiedRewritesToUndo = Effect.fnUntraced(function* (planned: readonly PlannedLiftingResultsWrite[]) {
  const unverified: { plan: PlannedLiftingResultsWrite; payload: string }[] = [];
  for (const plan of planned) {
    if (plan.previous.kind === 'unverified') unverified.push({ plan, payload: plan.previous.payload });
  }
  if (unverified.length === 0) return [];
  const current = yield* storedTexts(unverified.flatMap(({ plan }) => [...plan.chunkKeys, plan.key]));
  return unverified
    .filter(
      ({ plan }) =>
        current.get(plan.key) === plan.manifestPayload &&
        plan.chunkKeys.some((chunkKey) => !current.get(chunkKey)),
    )
    .map(({ plan, payload }): [string, string] => [plan.key, payload]);
});
