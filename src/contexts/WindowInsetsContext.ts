import { type EdgeInsets, useSafeAreaInsets } from 'react-native-safe-area-context';
import { createOptionalContext } from '@/contexts/createRequiredContext';

const [WindowInsetsProvider, useProvidedWindowInsets] = createOptionalContext<EdgeInsets>();

export { WindowInsetsProvider };

export function useWindowInsets(): EdgeInsets {
  const screenInsets = useSafeAreaInsets();
  return useProvidedWindowInsets() ?? screenInsets;
}

export function useIsTopInsetCovered(): boolean {
  return useSafeAreaInsets().top < useWindowInsets().top;
}
