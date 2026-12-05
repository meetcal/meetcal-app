import { Redirect } from 'expo-router'
import { useAuth } from '@clerk/expo'
import { ActivityIndicator, View } from 'react-native'
import { useEffect } from 'react'
import { DismissToRedirect } from '@/components/navigation/DismissToRedirect'
import * as WebBrowser from 'expo-web-browser'

WebBrowser.maybeCompleteAuthSession()

export default function OAuthNativeCallback() {
  const { isLoaded, isSignedIn } = useAuth()

  useEffect(() => {
    WebBrowser.maybeCompleteAuthSession()
  }, [])

  if (!isLoaded) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
        <ActivityIndicator />
      </View>
    )
  }

  if (isSignedIn) return <DismissToRedirect href="/(tabs)/(index)" />
  return <Redirect href="/(auth)/sign-in" />
}
