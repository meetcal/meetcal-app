import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  MutableResource,
  ResourceCacheEntry,
  ResourceSource,
  reconnectRefetchDelayMs,
} from "@/lib/data/mutable-resource";
import { subscribeToNetworkChanges } from "@/lib/networkUtils";
import { useScreenTiming } from "@/hooks/useScreenTiming";

export type MutableResourceState<T> = {
  data: T;
  error: string | null;
  refreshError: string | null;
  isInitialLoading: boolean;
  isRefreshing: boolean;
  lastUpdatedAt: number | null;
  source: ResourceSource | null;
  refresh: () => Promise<boolean>;
};

type UseMutableResourceOptions<T, TParams extends readonly unknown[]> = {
  resource: MutableResource<T, TParams>;
  params: TParams | null;
  initialData: T;
  screen?: string;
};

export function useMutableResource<T, TParams extends readonly unknown[]>(
  options: UseMutableResourceOptions<T, TParams>,
): MutableResourceState<T> {
  const { resource, params, initialData, screen } = options;
  const enabled = params !== null;

  const key = useMemo(
    () => (params === null ? null : resource.getKey(...params)),
    [params, resource],
  );
  const paramsRef = useRef(params);
  const sourceRef = useRef<ResourceSource | null>(null);
  const lastReconnectStateRef = useRef<boolean | null>(null);
  const previousKeyRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const initialDataRef = useRef(initialData);
  const publishedCountRef = useRef(0);
  paramsRef.current = params;
  initialDataRef.current = initialData;

  const [data, setData] = useState<T>(initialData);
  const [error, setError] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [isInitialLoading, setIsInitialLoading] = useState(enabled);
  const [loadStartedForKey, setLoadStartedForKey] = useState<string | null>(key);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(null);
  const [source, setSource] = useState<ResourceSource | null>(null);
  sourceRef.current = source;
  const shownTagRef = useRef<string | null | undefined>(undefined);
  const shownRef = useRef<ResourceCacheEntry<T>>({ data, lastUpdatedAt });
  shownRef.current = { data, lastUpdatedAt, tag: shownTagRef.current };
  const shownIsStoredRef = useRef(true);

  const refresh = useCallback(
    async (
      forceBackground = false,
      preloadedCache?: ResourceCacheEntry<T> | null,
    ): Promise<boolean> => {
      const activeParams = paramsRef.current;
      if (activeParams === null) return true;

      const hasDataOnScreen =
        sourceRef.current !== null || preloadedCache != null;
      if (hasDataOnScreen || forceBackground) {
        setIsRefreshing(true);
      } else {
        setIsInitialLoading(true);
      }

      const requestKey = resource.getKey(...activeParams);
      const isStale = () => {
        if (!mountedRef.current) return true;
        const current = paramsRef.current;
        return current === null || resource.getKey(...current) !== requestKey;
      };

      const compareWith =
        preloadedCache !== undefined
          ? preloadedCache
          : sourceRef.current !== null && shownIsStoredRef.current
            ? shownRef.current
            : undefined;
      try {
        const result = compareWith === undefined
          ? await resource.revalidate(...activeParams)
          : await resource.revalidateWithCached(compareWith, ...activeParams);
        if (isStale()) return true;
        shownIsStoredRef.current = result.stored !== false;
        shownTagRef.current = result.tag;
        setData(result.data);
        setLastUpdatedAt(result.lastUpdatedAt);
        setSource(result.source);
        setError(null);
        setRefreshError(null);
        return true;
      } catch (caughtError) {
        if (isStale()) return true;
        console.warn("Failed to load resource", { key: requestKey, error: caughtError });
        const message =
          caughtError instanceof Error
            ? caughtError.message
            : "An error occurred";
        if (hasDataOnScreen) {
          setRefreshError(message);
        } else {
          setError(message);
        }
        return false;
      } finally {
        if (!isStale()) {
          setIsRefreshing(false);
          setIsInitialLoading(false);
        }
      }
    },
    [resource],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refreshResource = useCallback(
    () => refresh(sourceRef.current !== null),
    [refresh],
  );

  useEffect(() => {
    let cancelled = false;

    async function loadResource() {
      setLoadStartedForKey(key);
      const activeParams = paramsRef.current;
      if (activeParams === null) {
        previousKeyRef.current = null;
        sourceRef.current = null;
        setData(initialDataRef.current);
        setError(null);
        setRefreshError(null);
        setLastUpdatedAt(null);
        setSource(null);
        setIsInitialLoading(false);
        setIsRefreshing(false);
        return;
      }

      const keyChanged = previousKeyRef.current !== key;
      previousKeyRef.current = key;

      setError(null);
      setRefreshError(null);
      setIsRefreshing(false);
      if (keyChanged) {
        sourceRef.current = null;
        shownTagRef.current = undefined;
        setData(initialDataRef.current);
        setLastUpdatedAt(null);
        setSource(null);
      }

      if (keyChanged || sourceRef.current === null) {
        setIsInitialLoading(true);
      }

      const publishedBefore = publishedCountRef.current;
      const cached = await resource.loadCached(...activeParams);
      if (cancelled) return;
      if (publishedCountRef.current !== publishedBefore) {
        setIsInitialLoading(false);
        return;
      }

      if (cached) {
        shownIsStoredRef.current = true;
        shownTagRef.current = cached.tag;
        setData(cached.data);
        setLastUpdatedAt(cached.lastUpdatedAt);
        setSource("cache");
        setIsInitialLoading(false);
        void refresh(true, cached);
        return;
      }

      await refresh(false, null);
    }

    loadResource().catch((loadError) => {
      if (cancelled) return;
      console.warn("Failed to load resource", { key, error: loadError });
      setError(
        loadError instanceof Error ? loadError.message : "An error occurred",
      );
      setIsInitialLoading(false);
      setIsRefreshing(false);
    });

    return () => {
      cancelled = true;
    };
  }, [enabled, key, refresh, resource]);

  useEffect(() => {
    if (!enabled || key === null) return;
    return resource.subscribe(key, (result) => {
      if (!mountedRef.current || previousKeyRef.current !== key) return;
      publishedCountRef.current += 1;
      shownIsStoredRef.current = result.stored !== false;
      shownTagRef.current = result.tag;
      setData((current) => (resource.isEqual(current, result.data) ? current : result.data));
      setLastUpdatedAt(result.lastUpdatedAt);
      setSource(result.source);
      setError(null);
      setRefreshError(null);
    });
  }, [enabled, key, resource]);

  useEffect(() => {
    if (!enabled) return;

    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = subscribeToNetworkChanges((isConnected) => {
      const previous = lastReconnectStateRef.current;
      lastReconnectStateRef.current = isConnected;
      if (isConnected && previous === false && reconnectTimer === null) {
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          refresh(true).catch((refreshError) => {
            console.error("Failed to revalidate resource after reconnect", {
              key,
              error: refreshError,
            });
          });
        }, reconnectRefetchDelayMs());
      }
    });

    return () => {
      if (reconnectTimer !== null) clearTimeout(reconnectTimer);
      unsubscribe();
    };
  }, [enabled, key, refresh]);

  const reportedInitialLoading = isInitialLoading || (key !== null && key !== loadStartedForKey);
  useScreenTiming(screen ?? null, { source, failed: error !== null });

  return {
    data,
    error,
    refreshError,
    isInitialLoading: reportedInitialLoading,
    isRefreshing,
    lastUpdatedAt,
    source,
    refresh: refreshResource,
  };
}
