import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

const mounted = new Set<ReactTestRenderer>();

afterEach(() => {
  act(() => {
    for (const tree of mounted) tree.unmount();
  });
  mounted.clear();
});

export function renderTree(element: React.ReactElement): ReactTestRenderer {
  let tree!: ReactTestRenderer;
  act(() => {
    tree = create(element);
  });
  mounted.add(tree);
  return tree;
}

export type RenderedHook<T> = {
  current: T;
  rerender: (useThing: () => T) => void;
};

export function renderHook<T>(useThing: () => T): RenderedHook<T> {
  const Host = ({ useIt }: { useIt: () => T }) => {
    const value = useIt();
    React.useLayoutEffect(() => {
      hook.current = value;
    });
    return null;
  };
  const hook: RenderedHook<T> = {
    current: undefined as T,
    rerender: (useNext) => {
      act(() => tree.update(<Host useIt={useNext} />));
    },
  };
  const tree = renderTree(<Host useIt={useThing} />);
  return hook;
}
