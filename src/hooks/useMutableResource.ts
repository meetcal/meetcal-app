import { useAtomValue } from "@effect/atom-react/Hooks";
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import * as Effect from "effect/Effect";
import { AtomRegistry } from "effect/reactivity/AtomRegistry";
import { useCallback, useContext, useEffect, useMemo, useRef } from "react";

import { useRetryOnReconnect } from "@/hooks/useRetryOnReconnect";
import { useScreenTiming } from "@/hooks/useScreenTiming";
import type { MutableResource } from "@/lib/data/mutable-resource";
import { idleResourceAtoms, resourceAtoms, type ResourceView } from "@/lib/data/resource-atoms";
import { promised } from "@/lib/effects";

export type MutableResourceState<T> = Omit<ResourceView<T>, "tag" | "isStored"> & {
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
  const registry = useContext(RegistryContext);
  const key = params === null ? null : resource.getKey(...params);

  const atoms = useMemo(
    () => (params === null ? idleResourceAtoms(initialData) : resourceAtoms(resource, params, initialData)),
    // oxlint-disable-next-line react/exhaustive-deps -- the key stands for the params, which callers may pass as a new array on every render
    [resource, key],
  );
  const shownAtoms = useRef(atoms);
  shownAtoms.current = atoms;

  useEffect(() => {
    const open = Effect.runFork(Effect.scoped(atoms.whileOpen).pipe(Effect.provideService(AtomRegistry, registry)));
    return () => open.interruptUnsafe();
  }, [atoms, registry]);
  const { tag: _tag, isStored: _isStored, ...view } = useAtomValue(atoms.view);

  const refreshing = useCallback(
    async (inBackground: boolean) => {
      const refreshedAtoms = shownAtoms.current;
      const succeeded = await promised(
        refreshedAtoms.refreshed({ inBackground }).pipe(Effect.provideService(AtomRegistry, registry)),
      );
      return succeeded || shownAtoms.current !== refreshedAtoms;
    },
    [registry],
  );
  const refresh = useCallback(() => refreshing(false), [refreshing]);

  useRetryOnReconnect(params !== null, () => {
    refreshing(true).catch((refreshError) => {
      console.error("Failed to revalidate resource after reconnect", { key, error: refreshError });
    });
  });
  useScreenTiming(screen ?? null, { source: view.source, failed: view.error !== null });

  return { ...view, refresh };
}
