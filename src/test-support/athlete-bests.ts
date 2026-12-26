import * as Effect from 'effect/Effect';

import type { AthleteBests } from '@/data/types/athletes';
import { bestsKey, type BestsOwner } from '@/lib/athletes';
import { attempting } from '@/lib/effects';

export const loadBests = jest.fn<Promise<Record<string, AthleteBests>>, [readonly string[]]>(async () => ({}));

export const bestsByOwner = <Bests>(byName: Record<string, Bests>, athletes: readonly BestsOwner[]): Record<string, Bests> =>
  Object.fromEntries(
    athletes.flatMap((athlete) => {
      const bests = byName[athlete.name];
      return bests === undefined ? [] : [[bestsKey(athlete), bests] as const];
    }),
  );

export const bestsLoaded = (athletes: readonly BestsOwner[]) =>
  attempting(() => loadBests(athletes.map(({ name }) => name))).pipe(Effect.map((byName) => bestsByOwner(byName, athletes)));
