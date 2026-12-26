import type { AthleteBests } from '@/data/types/athletes';
import { attempting } from '@/lib/effects';

export const loadBests = jest.fn<Promise<Record<string, AthleteBests>>, [readonly string[]]>(async () => ({}));

export const bestsLoaded = (names: readonly string[]) => attempting(() => loadBests(names));
