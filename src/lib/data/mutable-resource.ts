import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";

import { accessPassGeneration } from "@/lib/api/premium-queries";
import { bugsAsFailures, promised, thrownError } from "@/lib/effects";
import { isRecord } from "@/lib/is-record";

export type ResourceSource = "cache" | "network";

export type ResourceCacheEntry<T> = {
  data: T;
  lastUpdatedAt: number | null;
  tag?: string | null;
};

export type TaggedFresh<T> = { status: "unchanged" } | { status: "fresh"; data: T; tag: string | null };

type Stored<T> = ResourceCacheEntry<T> | null | void;

type Loading<A> = Effect.Effect<A, Error>;

type ComparisonOrigin = "disk" | "screen";

type StoreOutcome = { stored: true } | { stored: false; storeError: unknown };

export type ResourceFeed<T, TParams extends readonly unknown[]> =
  | {
      kind: "plain";
      fetch: (...params: TParams) => Loading<T>;
      persist: (data: T, ...params: TParams) => Loading<Stored<T>>;
    }
  | {
      kind: "tagged";
      fetch: (knownTag: string | null, ...params: TParams) => Loading<TaggedFresh<T>>;
      persist: (data: T, tag: string | null, ...params: TParams) => Loading<Stored<T>>;
    };

export type MutableResourceConfig<T, TParams extends readonly unknown[]> = {
  publicRead?: boolean;
  getKey: (...params: TParams) => string;
  requestScope?: (...params: TParams) => number | string;
  loadCached: (...params: TParams) => Loading<ResourceCacheEntry<T> | null>;
  source: ResourceFeed<T, TParams>;
  isEqual?: (left: T, right: T) => boolean;
  isPublishable?: (data: T) => boolean;
  keepCached?: (cached: T, fresh: T) => boolean;
  markVerified?: (...params: TParams) => Loading<unknown>;
};

export type ResourceRevalidation<T> = {
  data: T;
  changed: boolean;
  lastUpdatedAt: number | null;
  source: "network";
  stored?: boolean;
  storeError?: unknown;
  tag?: string | null;
  refusedFresh?: true;
};

export type MutableResource<T, TParams extends readonly unknown[]> = {
  getKey: (...params: TParams) => string;
  loadCached: (...params: TParams) => Promise<ResourceCacheEntry<T> | null>;
  revalidate: (...params: TParams) => Promise<ResourceRevalidation<T>>;
  revalidateWithCached(
    cached: ResourceCacheEntry<T> | null,
    ...params: TParams
  ): Promise<ResourceRevalidation<T>>;
  revalidateShown(shown: ResourceCacheEntry<T>, ...params: TParams): Promise<ResourceRevalidation<T>>;
  publishFresh(data: T, ...params: TParams): Promise<ResourceRevalidation<T>>;
  subscribe: (key: string, listener: (result: ResourceRevalidation<T>) => void) => () => void;
  isEqual(left: T, right: T): boolean;
};

function sortObjectKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortObjectKeys);
  }

  if (isRecord(value)) {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) sorted[key] = sortObjectKeys(value[key]);
    return sorted;
  }

  return value;
}

export function stableSerialize(value: unknown): string {
  return JSON.stringify(sortObjectKeys(value));
}

function definedKeyCount(record: Record<string, unknown>): number {
  let count = 0;
  for (const key of Object.keys(record)) if (record[key] !== undefined) count += 1;
  return count;
}

export function jsonEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    for (let index = 0; index < left.length; index += 1) {
      if (!jsonEqual(left[index] ?? null, right[index] ?? null)) return false;
    }
    return true;
  }
  if (!isRecord(left) || !isRecord(right)) return false;
  for (const key of Object.keys(left)) {
    const value = left[key];
    if (value === undefined) continue;
    if (!Object.prototype.hasOwnProperty.call(right, key) || !jsonEqual(value, right[key])) return false;
  }
  return definedKeyCount(left) === definedKeyCount(right);
}

export function defaultIsEqual<T>(left: T, right: T): boolean {
  return jsonEqual(left, right);
}

function asTagged<T, TParams extends readonly unknown[]>(
  source: ResourceFeed<T, TParams>,
): Extract<ResourceFeed<T, TParams>, { kind: "tagged" }> {
  if (source.kind === "tagged") return source;
  return {
    kind: "tagged",
    fetch: (_knownTag, ...params) => source.fetch(...params).pipe(Effect.map((data) => ({ status: "fresh", data, tag: null }))),
    persist: (data, _tag, ...params) => source.persist(data, ...params),
  };
}

class NothingToConfirm extends Data.TaggedError("NothingToConfirm")<{ message: string }> {}
class AccountChanged extends Data.TaggedError("AccountChanged")<{ message: string }> {}

const asked = <A>(work: () => Loading<A>) => Effect.suspend(work).pipe(bugsAsFailures);

type InFlight<T> = Promise<ResourceRevalidation<T>>;

export function createMutableResource<T, TParams extends readonly unknown[]>(
  config: MutableResourceConfig<T, TParams>,
): MutableResource<T, TParams> {
  const isEqual = config.isEqual ?? defaultIsEqual<T>;
  const source = asTagged(config.source);
  const inFlightRequests = new Map<string, InFlight<T>>();
  const listeners = new Map<string, Set<(result: ResourceRevalidation<T>) => void>>();

  const generation = config.publicRead ? () => 0 : accessPassGeneration;
  const stillCurrent = (owner: number) => generation() === owner
    ? Effect.void
    : Effect.fail(new AccountChanged({ message: "Account changed during the request" }));
  const cachedEntry = (params: TParams, owner: number) =>
    asked(() => config.loadCached(...params)).pipe(Effect.tap(() => stillCurrent(owner)));
  const persisted = (data: T, tag: string | null, params: TParams) => asked(() => source.persist(data, tag, ...params));

  const publish = (key: string, result: ResourceRevalidation<T>) => {
    if (config.isPublishable && !config.isPublishable(result.data)) return;
    for (const listener of [...(listeners.get(key) ?? [])]) {
      try {
        listener(result);
      } catch (listenerError) {
        console.error("Resource subscriber failed", { key, error: listenerError });
      }
    }
  };

  const markedVerified = (key: string, params: TParams) =>
    asked(() => config.markVerified?.(...params) ?? Effect.void).pipe(
      Effect.catch((failure) =>
        Effect.sync(() => {
          console.warn("Failed to record that the stored resource is current", { key, error: thrownError(failure) });
        }),
      ),
    );

  const failedStore = (key: string) => (failure: unknown) =>
    Effect.sync((): StoreOutcome => {
      const storeError = thrownError(failure);
      console.warn("Failed to persist fresh resource data; serving it uncached", { key, error: storeError });
      return { stored: false, storeError };
    });

  const isMissingFromDisk = (params: TParams, owner: number) =>
    cachedEntry(params, owner).pipe(
      Effect.map((entry) => entry === null),
      Effect.catch(() => Effect.succeed(false)),
    );

  const storedAgainIfMissing = Effect.fnUntraced(function* (shown: ResourceCacheEntry<T>, params: TParams, owner: number) {
    if (!(yield* isMissingFromDisk(params, owner))) return { stored: true } satisfies StoreOutcome;
    return yield* persisted(shown.data, shown.tag ?? null, params).pipe(
      Effect.as<StoreOutcome>({ stored: true }),
      Effect.catch(failedStore(config.getKey(...params))),
    );
  });

  const freshAccepted = Effect.fnUntraced(function* (
    cacheEntry: ResourceCacheEntry<T> | null,
    fresh: T,
    tag: string | null,
    params: TParams,
    origin: ComparisonOrigin,
    owner: number,
  ) {
    const key = config.getKey(...params);
    const knownTag = cacheEntry?.tag ?? null;
    if (cacheEntry && config.keepCached?.(cacheEntry.data, fresh)) {
      return {
        data: cacheEntry.data,
        changed: false,
        lastUpdatedAt: cacheEntry.lastUpdatedAt ?? Date.now(),
        source: "network",
        tag: knownTag,
        refusedFresh: true,
      } satisfies ResourceRevalidation<T>;
    }
    const sameVersion = tag !== null && tag === knownTag;
    const changed = !cacheEntry || (!sameVersion && !isEqual(cacheEntry.data, fresh));
    const retag = !changed && tag !== knownTag;
    let stored: Stored<T> = null;
    let outcome: StoreOutcome = { stored: true };
    if (changed || retag) {
      const storing = yield* Effect.result(persisted(fresh, tag, params));
      if (Result.isSuccess(storing)) {
        stored = storing.success;
      } else {
        const failed = yield* failedStore(key)(storing.failure);
        if (changed) outcome = failed;
      }
    } else if (origin === "screen") {
      outcome = yield* storedAgainIfMissing({ data: fresh, tag, lastUpdatedAt: null }, params, owner);
    }
    if (!changed) yield* markedVerified(key, params);
    yield* stillCurrent(owner);

    const result: ResourceRevalidation<T> = {
      data: changed ? fresh : cacheEntry.data,
      changed,
      lastUpdatedAt: stored?.lastUpdatedAt ?? cacheEntry?.lastUpdatedAt ?? Date.now(),
      source: "network",
      ...outcome,
      tag,
    };
    publish(key, result);
    return result;
  });

  const revalidated = Effect.fnUntraced(function* (
    key: string,
    cached: ResourceCacheEntry<T> | null | undefined,
    origin: ComparisonOrigin,
    params: TParams,
    owner: number,
  ) {
    const cacheEntry = cached === undefined ? yield* cachedEntry(params, owner) : cached;
    const knownTag = cacheEntry?.tag ?? null;
    const answer = yield* asked(() => source.fetch(knownTag, ...params));
    yield* stillCurrent(owner);
    if (answer.status === "fresh") return yield* freshAccepted(cacheEntry, answer.data, answer.tag, params, origin, owner);
    if (!cacheEntry) return yield* new NothingToConfirm({ message: `${key} answered unchanged with nothing cached` });

    const outcome = origin === "screen" ? yield* storedAgainIfMissing(cacheEntry, params, owner) : null;
    const result: ResourceRevalidation<T> = {
      data: cacheEntry.data,
      changed: false,
      lastUpdatedAt: cacheEntry.lastUpdatedAt ?? Date.now(),
      source: "network",
      ...outcome,
      tag: knownTag,
    };
    yield* markedVerified(key, params);
    yield* stillCurrent(owner);
    publish(key, result);
    return result;
  });

  const revalidateAgainst = (
    cached: ResourceCacheEntry<T> | null | undefined,
    origin: ComparisonOrigin,
    params: TParams,
  ): InFlight<T> => {
    const key = config.getKey(...params);
    const owner = generation();
    const requestKey = `${owner}:${config.requestScope?.(...params) ?? 0}:${key}`;
    const existingRequest = inFlightRequests.get(requestKey);
    if (existingRequest) return existingRequest;

    const request = promised(revalidated(key, cached, origin, params, owner)).finally(() => inFlightRequests.delete(requestKey));
    inFlightRequests.set(requestKey, request);
    return request;
  };

  const freshPublished = Effect.fnUntraced(function* (data: T, params: TParams) {
    const owner = generation();
    return yield* freshAccepted(yield* cachedEntry(params, owner), data, null, params, "disk", owner);
  });

  return {
    getKey: (...params) => config.getKey(...params),
    loadCached: async (...params) => promised(cachedEntry(params, generation())),
    revalidate: async (...params) => revalidateAgainst(undefined, "disk", params),
    revalidateWithCached: async (cached, ...params) => revalidateAgainst(cached, "disk", params),
    revalidateShown: async (shown, ...params) => revalidateAgainst(shown, "screen", params),
    publishFresh: async (data, ...params) => promised(freshPublished(data, params)),
    subscribe: (key, listener) => {
      let keyListeners = listeners.get(key);
      if (!keyListeners) {
        keyListeners = new Set();
        listeners.set(key, keyListeners);
      }
      keyListeners.add(listener);
      return () => {
        const current = listeners.get(key);
        if (!current) return;
        current.delete(listener);
        if (current.size === 0) listeners.delete(key);
      };
    },
    isEqual,
  };
}
