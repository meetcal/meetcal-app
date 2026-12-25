import { createContext, useContext, type Provider } from 'react';

export function createRequiredContext<T>(name: string): [Provider<T | undefined>, () => T] {
  const Context = createContext<T | undefined>(undefined);

  function useRequiredContext(): T {
    const value = useContext(Context);
    if (value === undefined) throw new Error(`use${name} must be used within a ${name}Provider`);
    return value;
  }

  return [Context.Provider, useRequiredContext];
}
