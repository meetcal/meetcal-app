import { useAuth } from "@clerk/expo";
import { AuthView } from "@clerk/expo/native-components";
import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useRef } from "react";

import { cacheAuthState } from "@/lib/authCache";
import { paywallRouteFor, recordPremiumIntent } from "@/lib/premium-intent";
import { returnToOrigin } from "@/utils/returnToOrigin";

export default function SignInScreen() {
  const { isSignedIn, isLoaded, userId } = useAuth({
    treatPendingAsSignedOut: false,
  });
  const { from, feature } = useLocalSearchParams<{
    from?: string;
    feature?: string;
  }>();
  const hasHandledAuth = useRef(false);

  useEffect(() => {
    if (!isLoaded || !isSignedIn || hasHandledAuth.current) return;
    hasHandledAuth.current = true;

    void cacheAuthState(true, userId ?? undefined).finally(() => {
      returnToOrigin(router, from);

      const paywall = recordPremiumIntent({ userId, feature, from });
      if (paywall) router.push(paywallRouteFor(paywall));
    });
  }, [feature, from, isLoaded, isSignedIn, userId]);

  return <AuthView mode="signInOrUp" isDismissible={false} />;
}
