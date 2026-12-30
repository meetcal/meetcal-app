import { useAuth } from "@clerk/expo";
import { AuthView } from "@clerk/expo/native-components";
import { router, useLocalSearchParams } from "expo-router";
import * as Effect from "effect/Effect";
import { useEffect, useRef } from "react";

import { EmptyState } from "@/components/ui/EmptyState";
import { useIsUnder13 } from "@/hooks/useKnownAge";
import { authStateCached } from "@/lib/authCache";
import { bugsReported } from "@/lib/effects";
import { paywallRouteFor, recordPremiumIntent } from "@/lib/premium-intent";
import { ACCOUNT_AGE_TITLE, OPEN_TO_EVERYONE } from "@/lib/under-13-copy";
import { returnToOrigin } from "@/utils/returnToOrigin";

export default function SignInScreen() {
  const { isSignedIn, isLoaded, userId } = useAuth({
    treatPendingAsSignedOut: false,
  });
  const { from, feature } = useLocalSearchParams<{
    from?: string;
    feature?: string;
  }>();
  const isUnder13 = useIsUnder13();
  const hasHandledAuth = useRef(false);

  useEffect(() => {
    if (!isLoaded || !isSignedIn || hasHandledAuth.current) return;
    hasHandledAuth.current = true;

    const screenLeft = Effect.sync(() => {
      returnToOrigin(router, from);

      const paywall = recordPremiumIntent({ userId, feature, from });
      if (paywall) router.push(paywallRouteFor(paywall));
    });
    Effect.runFork(
      authStateCached(true, userId ?? undefined).pipe(Effect.ensuring(screenLeft), bugsReported("Error finishing the sign-in:")),
    );
  }, [feature, from, isLoaded, isSignedIn, userId]);

  if (isUnder13) {
    return (
      <EmptyState
        title={ACCOUNT_AGE_TITLE}
        message={OPEN_TO_EVERYONE}
        actionLabel="Go Back"
        onActionPress={() => returnToOrigin(router, from)}
      />
    );
  }

  return <AuthView mode="signInOrUp" isDismissible={false} />;
}
