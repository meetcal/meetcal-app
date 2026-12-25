import { isRecord } from "@/lib/is-record";

export type ResourceSource = "cache" | "network";

export type ResourceCacheEntry<T> = {
  data: T;
  lastUpdatedAt: number | null;
  tag?: string | null;
};

export type TaggedFresh<T> = { status: "unchanged" } | { status: "fresh"; data: T; tag: string | null };

type Stored<T> = ResourceCacheEntry<T> | null | void;

type ComparisonOrigin = "disk" | "screen";

type StoreOutcome = { stored: true } | { stored: false; storeError: unknown };

export type ResourceFeed<T, TParams extends readonly unknown[]> =
  | {
      kind: "plain";
      fetch: (...params: TParams) => Promise<T>;
      persist: (data: T, ...params: TParams) => Promise<Stored<T>>;
    }
  | {
      kind: "tagged";
      fetch: (knownTag: string | null, ...params: TParams) => Promise<TaggedFresh<T>>;
      persist: (data: T, tag: string | null, ...params: TParams) => Promise<Stored<T>>;
    };

export type MutableResourceConfig<T, TParams extends readonly unknown[]> = {
  getKey: (...params: TParams) => string;
  loadCached: (...params: TParams) => Promise<ResourceCacheEntry<T> | null>;
  source: ResourceFeed<T, TParams>;
  isEqual?: (left: T, right: T) => boolean;
  isPublishable?: (data: T) => boolean;
  keepCached?: (cached: T, fresh: T) => boolean;
  markVerified?: (...params: TParams) => Promise<unknown>;
};

export type ResourceRevalidation<T> = {
  data: T;
  changed: boolean;
  lastUpdatedAt: number | null;
  source: "network";
  stored?: boolean;
  storeError?: unknown;
  tag?: string | null;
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
    fetch: async (_knownTag, ...params) => ({ status: "fresh", data: await source.fetch(...params), tag: null }),
    persist: (data, _tag, ...params) => source.persist(data, ...params),
  };
}

export function createMutableResource<T, TParams extends readonly unknown[]>(
  config: MutableResourceConfig<T, TParams>,
): MutableResource<T, TParams> {
  const isEqual = config.isEqual ?? defaultIsEqual<T>;
  const source = asTagged(config.source);
  const inFlightRequests = new Map<string, Promise<ResourceRevalidation<T>>>();
  const listeners = new Map<string, Set<(result: ResourceRevalidation<T>) => void>>();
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
  const markVerified = async (key: string, params: TParams) => {
    try {
      await config.markVerified?.(...params);
    } catch (error) {
      console.warn("Failed to record that the stored resource is current", { key, error });
    }
  };
  const reportFailedStore = (key: string, storeError: unknown): StoreOutcome => {
    console.warn("Failed to persist fresh resource data; serving it uncached", { key, error: storeError });
    return { stored: false, storeError };
  };
  const isMissingFromDisk = async (params: TParams): Promise<boolean> => {
    try {
      return (await config.loadCached(...params)) === null;
    } catch {
      return false;
    }
  };
  const storeAgainIfMissing = async (shown: ResourceCacheEntry<T>, params: TParams): Promise<StoreOutcome> => {
    if (!(await isMissingFromDisk(params))) return { stored: true };
    try {
      await source.persist(shown.data, shown.tag ?? null, ...params);
      return { stored: true };
    } catch (storeError) {
      return reportFailedStore(config.getKey(...params), storeError);
    }
  };
  const acceptFresh = async (
    cacheEntry: ResourceCacheEntry<T> | null,
    fresh: T,
    tag: string | null,
    params: TParams,
    origin: ComparisonOrigin = "disk",
  ): Promise<ResourceRevalidation<T>> => {
    const key = config.getKey(...params);
    const knownTag = cacheEntry?.tag ?? null;
    if (cacheEntry && config.keepCached?.(cacheEntry.data, fresh)) {
      return {
        data: cacheEntry.data,
        changed: false,
        lastUpdatedAt: cacheEntry.lastUpdatedAt ?? Date.now(),
        source: "network",
        tag: knownTag,
      };
    }
    const sameVersion = tag !== null && tag === knownTag;
    const changed = !cacheEntry || (!sameVersion && !isEqual(cacheEntry.data, fresh));
    const retag = !changed && tag !== knownTag;
    let persisted: Stored<T> = null;
    let outcome: StoreOutcome = { stored: true };
    if (changed || retag) {
      try {
        persisted = await source.persist(fresh, tag, ...params);
      } catch (persistError) {
        const failed = reportFailedStore(key, persistError);
        if (changed) outcome = failed;
      }
    } else if (origin === "screen") {
      outcome = await storeAgainIfMissing({ ...cacheEntry, tag }, params);
    }
    if (!changed) await markVerified(key, params);

    const result: ResourceRevalidation<T> = {
      data: changed ? fresh : cacheEntry.data,
      changed,
      lastUpdatedAt:
        persisted?.lastUpdatedAt ?? cacheEntry?.lastUpdatedAt ?? Date.now(),
      source: "network",
      ...outcome,
      tag,
    };
    publish(key, result);
    return result;
  };
  const revalidateAgainst = async (
    cached: ResourceCacheEntry<T> | null | undefined,
    origin: ComparisonOrigin,
    params: TParams,
  ) => {
    const key = config.getKey(...params);
    const existingRequest = inFlightRequests.get(key);
    if (existingRequest) return existingRequest;

    const request = (async (): Promise<ResourceRevalidation<T>> => {
      const cacheEntry = cached === undefined
        ? await config.loadCached(...params)
        : cached;
      const knownTag = cacheEntry?.tag ?? null;
      const answer = await source.fetch(knownTag, ...params);
      if (answer.status === "unchanged") {
        if (!cacheEntry) throw new Error(`${key} answered unchanged with nothing cached`);
        const outcome = origin === "screen" ? await storeAgainIfMissing(cacheEntry, params) : null;
        const result: ResourceRevalidation<T> = {
          data: cacheEntry.data,
          changed: false,
          lastUpdatedAt: cacheEntry.lastUpdatedAt ?? Date.now(),
          source: "network",
          ...outcome,
          tag: knownTag,
        };
        await markVerified(key, params);
        publish(key, result);
        return result;
      }
      return acceptFresh(cacheEntry, answer.data, answer.tag, params, origin);
    })().finally(() => inFlightRequests.delete(key));

    inFlightRequests.set(key, request);
    return request;
  };

  return {
    getKey: (...params) => config.getKey(...params),
    loadCached: (...params) => config.loadCached(...params),
    revalidate: async (...params) => revalidateAgainst(undefined, "disk", params),
    revalidateWithCached: async (cached, ...params) => revalidateAgainst(cached, "disk", params),
    revalidateShown: async (shown, ...params) => revalidateAgainst(shown, "screen", params),
    publishFresh: async (data, ...params) =>
      acceptFresh(await config.loadCached(...params), data, null, params),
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
