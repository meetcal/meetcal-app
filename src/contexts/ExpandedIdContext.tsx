import { tappedSelection, type AthleteSelection } from '@/lib/athlete-selection';
import React, { createContext, useCallback, useContext, useState, useSyncExternalStore } from 'react';

type ExpandedStore = {
  get: () => AthleteSelection | null;
  set: (next: AthleteSelection | null) => void;
  subscribe: (listener: () => void) => () => void;
};

function createExpandedStore(): ExpandedStore {
  let expanded: AthleteSelection | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => expanded,
    set: (next) => {
      if (next === expanded) return;
      expanded = next;
      listeners.forEach((listener) => listener());
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

const ExpandedIdContext = createContext<ExpandedStore | undefined>(undefined);

export function ExpandedIdProvider({ children }: { children: React.ReactNode }) {
  const [store] = useState(createExpandedStore);

  return (
    <ExpandedIdContext.Provider value={store}>
      {children}
    </ExpandedIdContext.Provider>
  );
}

function useExpandedStore(): ExpandedStore {
  const store = useContext(ExpandedIdContext);
  if (store === undefined) {
    throw new Error('Expanded rows must be used within an ExpandedIdProvider');
  }
  return store;
}

export function useExpandedId(): string | null {
  return useExpandedSelection().selection?.key ?? null;
}

export function useExpandedSelection(): {
  selection: AthleteSelection | null;
  onSelect: (selection: AthleteSelection) => void;
} {
  const store = useExpandedStore();
  const selection = useSyncExternalStore(store.subscribe, store.get, store.get);
  return { selection, onSelect: store.set };
}

export function useSetExpandedId(): (id: string) => void {
  const store = useExpandedStore();
  return useCallback((id) => store.set(tappedSelection(store.get(), id)), [store]);
}

export function useExpandedRow(key: string): {
  isExpanded: boolean;
  toggle: () => boolean;
} {
  const store = useExpandedStore();
  const isExpanded = useSyncExternalStore(
    store.subscribe,
    () => store.get()?.key === key,
    () => store.get()?.key === key,
  );
  const toggle = useCallback(() => {
    const willExpand = store.get()?.key !== key;
    store.set(willExpand ? tappedSelection(null, key) : null);
    return willExpand;
  }, [store, key]);
  return { isExpanded, toggle };
}
