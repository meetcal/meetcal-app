import {
  createMutableResource,
  type MutableResource,
  type MutableResourceConfig,
  type ResourceCacheEntry,
  type TaggedFresh,
} from '@/lib/data/mutable-resource';
import { attempting } from '@/lib/effects';

type Stored<T> = ResourceCacheEntry<T> | null | void;

export type PromisedConfig<T, TParams extends readonly unknown[]> = Pick<
  MutableResourceConfig<T, TParams>,
  'getKey' | 'isEqual' | 'isPublishable' | 'keepCached'
> & {
  loadCached: (...params: TParams) => Promise<ResourceCacheEntry<T> | null>;
  markVerified?: (...params: TParams) => Promise<unknown>;
  source:
    | {
        kind: 'plain';
        fetch: (...params: TParams) => Promise<T>;
        persist: (data: T, ...params: TParams) => Promise<Stored<T>>;
      }
    | {
        kind: 'tagged';
        fetch: (knownTag: string | null, ...params: TParams) => Promise<TaggedFresh<T>>;
        persist: (data: T, tag: string | null, ...params: TParams) => Promise<Stored<T>>;
      };
};

export function createPromisedResource<T, TParams extends readonly unknown[]>({
  loadCached,
  markVerified,
  source,
  ...config
}: PromisedConfig<T, TParams>): MutableResource<T, TParams> {
  return createMutableResource<T, TParams>({
    ...config,
    loadCached: (...params) => attempting(() => loadCached(...params)),
    ...(markVerified ? { markVerified: (_data: T, ...params: TParams) => attempting(() => markVerified(...params)) } : {}),
    source:
      source.kind === 'plain'
        ? {
            kind: 'plain',
            fetch: (...params) => attempting(() => source.fetch(...params)),
            persist: (data, ...params) => attempting(() => source.persist(data, ...params)),
          }
        : {
            kind: 'tagged',
            fetch: (knownTag, ...params) => attempting(() => source.fetch(knownTag, ...params)),
            persist: (data, tag, ...params) => attempting(() => source.persist(data, tag, ...params)),
          },
  });
}
