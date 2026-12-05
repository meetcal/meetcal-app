import { Stack } from 'expo-router'
import { useAuth } from '@clerk/expo'
import { useEffect, useState } from 'react'
import { getCachedAuthState } from '@/lib/authCache'
import { isNetworkAvailable, subscribeToNetworkChanges } from '@/lib/networkUtils'
import { resolveAuthRouteTarget } from '@/utils/authGuard'
import { DismissToRedirect } from '@/components/navigation/DismissToRedirect'

export default function AuthRoutesLayout() {
  const { isSignedIn, isLoaded: isClerkLoaded } = useAuth()
  const [isCacheLoading, setIsCacheLoading] = useState(true)
  const [cachedIsSignedIn, setCachedIsSignedIn] = useState<boolean | null>(null)
  const [isOffline, setIsOffline] = useState(false)
  const [error, setError] = useState<Error | null>(null)

  useEffect(() => {
    let cancelled = false

    async function recheckNetwork() {
      try {
        const hasNetwork = await isNetworkAvailable()
        if (!cancelled) setIsOffline(!hasNetwork)
      } catch (err) {
        console.error('[AuthLayout] Error checking network availability:', err)
        if (!cancelled) setIsOffline(true)
      }
    }

    void recheckNetwork()

    const unsubscribe = subscribeToNetworkChanges(isConnected => {
      if (!cancelled) setIsOffline(!isConnected)
    })

    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])

  useEffect(() => {
    let cancelled = false

    const checkAuthState = async () => {
      setIsCacheLoading(true)
      try {
        const cachedState = await getCachedAuthState()
        if (cancelled) return
        setCachedIsSignedIn(cachedState?.isSignedIn ?? null)
        setError(null)
      } catch (e) {
        console.error('Error checking cached auth state:', e)
        if (cancelled) return
        setError(e instanceof Error ? e : new Error(String(e)))
        setCachedIsSignedIn(false)
      } finally {
        if (!cancelled) setIsCacheLoading(false)
      }
    }

    void checkAuthState()

    return () => {
      cancelled = true
    }
  }, [])

  const target = resolveAuthRouteTarget({
    isOffline,
    isCacheLoading,
    hasError: error !== null,
    isClerkLoaded,
    isSignedIn,
    cachedIsSignedIn,
  })

  const [hasShownAuthStack, setHasShownAuthStack] = useState(false)
  if (target === 'auth' && !hasShownAuthStack) setHasShownAuthStack(true)

  if (hasShownAuthStack || target === 'auth') {
    return <Stack screenOptions={{ headerShown: false }} />
  }
  if (target === 'loading') return null
  return <DismissToRedirect href="/(tabs)/(index)" />
}
