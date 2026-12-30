import { useSyncExternalStore } from 'react';

import { isKnownMinor, isKnownUnder13, onKnownAgeChange } from '@/lib/known-age';

export const useIsMinor = (): boolean => useSyncExternalStore(onKnownAgeChange, isKnownMinor);

export const useIsUnder13 = (): boolean => useSyncExternalStore(onKnownAgeChange, isKnownUnder13);
