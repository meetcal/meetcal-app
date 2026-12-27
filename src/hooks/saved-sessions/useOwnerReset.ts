import { useEffect, useRef } from 'react';

export function useOwnerReset(userId: string | null, signedOut: boolean) {
  const lastOwner = useRef<string | null | undefined>(userId ?? undefined);
  const reset = userId
    ? Boolean(lastOwner.current && lastOwner.current !== userId)
    : signedOut && lastOwner.current !== null;
  useEffect(() => {
    if (userId || signedOut) lastOwner.current = userId;
  }, [userId, signedOut]);
  return reset;
}
