import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';

import { isMinorAgeGroup, type KnownAgeGroup, type MinorAgeGroup } from '@/lib/age-group';

type AccountAge = { userId: string; group: MinorAgeGroup | null };

let device: KnownAgeGroup | null = null;
let account: AccountAge | null = null;
let isSignInKnown = false;
const settled = Deferred.makeUnsafe<void>();
const confirmed = new Map<string, Deferred.Deferred<void>>();
const listeners = new Set<() => void>();

const changed = () => {
  for (const listener of listeners) listener();
};

export function onKnownAgeChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const deviceAgeGroup = (): KnownAgeGroup | null => device;

export const knownAgeGroup = (): KnownAgeGroup | null => device ?? account?.group ?? null;

export const isKnownMinor = (): boolean => isMinorAgeGroup(knownAgeGroup());

export const isKnownUnder13 = (): boolean => knownAgeGroup() === 'under13';

export function deviceAgeKnown(group: KnownAgeGroup | null): void {
  device = group;
  changed();
}

export function deviceAgeSettled(): void {
  Effect.runSync(Deferred.succeed(settled, undefined));
}

export const deviceAgeAwaited: Effect.Effect<void> = Effect.suspend(() => Deferred.await(settled));

function confirmation(userId: string) {
  const waiting = confirmed.get(userId) ?? Deferred.makeUnsafe<void>();
  confirmed.set(userId, waiting);
  return waiting;
}

export function accountAgeKnown(userId: string, group: MinorAgeGroup | null): void {
  account = { userId, group };
  changed();
}

export function lastAccountAgeKnown(userId: string, group: MinorAgeGroup | null): void {
  if (!isSignInKnown) accountAgeKnown(userId, group);
}

export function accountAgeConfirmed(userId: string, group: MinorAgeGroup | null): void {
  accountAgeKnown(userId, group);
  Effect.runSync(Deferred.succeed(confirmation(userId), undefined));
}

export const accountAgeAwaited = (userId: string): Effect.Effect<void> => Effect.suspend(() => Deferred.await(confirmation(userId)));

export function signedInAccountIs(userId: string | null): void {
  isSignInKnown = true;
  if (account === null || account.userId === userId) return;
  confirmed.delete(account.userId);
  account = null;
  changed();
}
