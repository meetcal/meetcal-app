export interface StorageUserInputs {
  clerkUserId: string | null | undefined;
  isClerkLoaded: boolean;
  hasNetwork: boolean;
  cachedUserId: string | null;
}

export function resolveStorageUserId({
  clerkUserId,
  isClerkLoaded,
  hasNetwork,
  cachedUserId,
}: StorageUserInputs): string | null {
  if (clerkUserId) return clerkUserId;
  if (isClerkLoaded && hasNetwork) return null;
  return cachedUserId;
}
