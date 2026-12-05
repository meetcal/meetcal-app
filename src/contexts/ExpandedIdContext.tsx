import React, { createContext, useCallback, useContext, useState, useSyncExternalStore } from 'react';

type ExpandedStore = {
  get: () => string | null;
  set: (next: string | null) => void;
  subscribe: (listener: () => void) => () => void;
};

function createExpandedStore(): ExpandedStore {
  let expandedId: string | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => expandedId,
    set: (next) => {
      if (next === expandedId) return;
      expandedId = next;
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

export function useExpandedRow(key: string): {
  isExpanded: boolean;
  toggle: () => boolean;
} {
  const store = useContext(ExpandedIdContext);
  if (store === undefined) {
    throw new Error('useExpandedRow must be used within an ExpandedIdProvider');
  }
  const isExpanded = useSyncExternalStore(
    store.subscribe,
    () => store.get() === key,
    () => store.get() === key,
  );
  const toggle = useCallback(() => {
    const willExpand = store.get() !== key;
    store.set(willExpand ? key : null);
    return willExpand;
  }, [store, key]);
  return { isExpanded, toggle };
}
