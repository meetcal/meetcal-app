import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';

import { isMinorAgeGroup, type KnownAgeGroup, type MinorAgeGroup } from '@/lib/age-group';

type AccountAge = { userId: string; group: MinorAgeGroup | null; verified: boolean };

let device: KnownAgeGroup | null = null;
let account: AccountAge | null = null;
let signedInUser: string | null | undefined;
let recheckAt = Infinity;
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

export const deviceAgeExpired = () => Date.now() >= recheckAt;

export const deviceAgeGroup = (): KnownAgeGroup | null => device === 'adult' && deviceAgeExpired() ? null : device;

export const knownAgeGroup = (): KnownAgeGroup | null => deviceAgeGroup() ?? account?.group ?? null;

export const isKnownMinor = (): boolean => isMinorAgeGroup(knownAgeGroup());

export const isKnownUnder13 = (): boolean => knownAgeGroup() === 'under13';

export const canShareAnalytics = () =>
  !isKnownMinor() && (signedInUser === null || (account?.verified === true && account.userId === signedInUser));

export function deviceAgeKnown(group: KnownAgeGroup | null, expires = Infinity): void {
  device = group;
  recheckAt = expires;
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
  if (account?.userId === userId) return;
  setAccountAge(userId, group, false);
}

function setAccountAge(userId: string, group: MinorAgeGroup | null, verified: boolean): void {
  account = { userId, group, verified };
  changed();
}

export function lastAccountAgeKnown(userId: string, group: MinorAgeGroup | null): void {
  if (signedInUser === undefined) accountAgeKnown(userId, group);
}

export function accountAgeConfirmed(userId: string, group: MinorAgeGroup | null): void {
  setAccountAge(userId, group, true);
  Effect.runSync(Deferred.succeed(confirmation(userId), undefined));
}

export const accountAgeAwaited = (userId: string): Effect.Effect<void> => Effect.suspend(() => Deferred.await(confirmation(userId)));

export function signedInAccountIs(userId: string | null): void {
  signedInUser = userId;
  if (account === null || account.userId === userId) return;
  confirmed.delete(account.userId);
  account = null;
  changed();
}
