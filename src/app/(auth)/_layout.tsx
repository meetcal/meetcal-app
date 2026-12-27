import { Stack } from 'expo-router'
import { useAuth } from '@clerk/expo'
import { useState } from 'react'
import { useCachedSignIn } from '@/hooks/useAccountObservation'
import { useIsOffline } from '@/hooks/useIsOffline'
import { resolveAuthRouteTarget } from '@/utils/authGuard'
import { DismissToRedirect } from '@/components/navigation/DismissToRedirect'

export default function AuthRoutesLayout() {
  const { isSignedIn, isLoaded: isClerkLoaded } = useAuth()
  const { resolved, hint, signedOut, readOnly } = useCachedSignIn()
  const { isOffline } = useIsOffline()

  const target = resolveAuthRouteTarget({
    isOffline,
    isCacheLoading: !resolved,
    hasError: readOnly && !isSignedIn,
    isClerkLoaded,
    isSignedIn,
    cachedIsSignedIn: signedOut ? false : hint?.isSignedIn ?? null,
  })

  const [hasShownAuthStack, setHasShownAuthStack] = useState(false)
  if (target === 'auth' && !hasShownAuthStack) setHasShownAuthStack(true)

  if (hasShownAuthStack || target === 'auth') {
    return <Stack screenOptions={{ headerShown: false }} />
  }
  if (target === 'loading') return null
  return <DismissToRedirect href="/(tabs)/(index)" />
}
