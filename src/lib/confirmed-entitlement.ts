export interface ConfirmedEntitlement {
  appUserId: string | null;
  isSubscribed: boolean;
  simulated?: boolean;
}

export function confirmedSubscriptionFor(
  entitlement: ConfirmedEntitlement | null,
  userId: string | null | undefined,
): boolean | null {
  if (!entitlement || !userId) return null;
  if (entitlement.simulated) return entitlement.isSubscribed;
  return entitlement.appUserId === userId ? entitlement.isSubscribed : null;
}
