const deleted = new Set<string>();
const listeners = new Set<(userId: string) => void>();

export function markAccountDeleted(userId: string): void {
  deleted.add(userId);
  for (const listener of listeners) listener(userId);
}

export function onAccountDeleted(listener: (userId: string) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function isAccountDeleted(userId: string): boolean {
  return deleted.has(userId);
}

export function clearAccountDeleted(userId: string): void {
  deleted.delete(userId);
}
