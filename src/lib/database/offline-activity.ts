import * as Effect from 'effect/Effect';

export type OfflineBulkAction = 'refresh' | 'delete';

export type OfflineActivity = {
  readonly bulk: OfflineBulkAction | null;
  readonly items: ReadonlySet<string>;
  readonly settled: number;
};

const IDLE: OfflineActivity = { bulk: null, items: new Set(), settled: 0 };

let activity: OfflineActivity = IDLE;
const listeners = new Set<() => void>();

function publish(next: OfflineActivity): void {
  activity = next;
  for (const listener of listeners) listener();
}

export function getOfflineActivity(): OfflineActivity {
  return activity;
}

export function subscribeOfflineActivity(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function claimOfflineItem(id: string): boolean {
  if (!id) throw new Error('Offline activity: empty item id');
  if (activity.bulk || activity.items.has(id)) return false;
  const items = new Set(activity.items);
  items.add(id);
  publish({ ...activity, items });
  return true;
}

export function releaseOfflineItem(id: string): void {
  if (!activity.items.has(id)) return;
  const items = new Set(activity.items);
  items.delete(id);
  publish({ ...activity, items, settled: activity.settled + 1 });
}

export type BulkClaim = 'claimed' | 'bulk-running' | 'items-running';

export function claimOfflineBulk(action: OfflineBulkAction): BulkClaim {
  if (activity.bulk) return 'bulk-running';
  if (activity.items.size > 0) return 'items-running';
  publish({ ...activity, bulk: action });
  return 'claimed';
}

export function releaseOfflineBulk(action: OfflineBulkAction): void {
  if (activity.bulk !== action) return;
  publish({ ...activity, bulk: null, settled: activity.settled + 1 });
}

export const withOfflineItem = <E>(id: string, work: Effect.Effect<void, E>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => claimOfflineItem(id)),
    (claimed) => claimed ? work : Effect.void,
    (claimed) => claimed ? Effect.sync(() => releaseOfflineItem(id)) : Effect.void,
  );

export const withOfflineBulk = <A, E, B>(
  action: OfflineBulkAction,
  work: Effect.Effect<A, E>,
  busy: (reason: Exclude<BulkClaim, 'claimed'>) => Effect.Effect<B>,
) =>
  Effect.acquireUseRelease(
    Effect.sync(() => claimOfflineBulk(action)),
    (claim): Effect.Effect<A | B, E> => claim === 'claimed' ? work : busy(claim),
    (claim) => claim === 'claimed' ? Effect.sync(() => releaseOfflineBulk(action)) : Effect.void,
  );

export function resetOfflineActivityForTests(): void {
  activity = IDLE;
  listeners.clear();
}
