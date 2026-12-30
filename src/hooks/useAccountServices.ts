import { useAuth, useUser } from "@clerk/expo";
import * as Effect from "effect/Effect";
import { router } from "expo-router";
import { useEffect, useEffectEvent } from "react";
import { OneSignal } from "react-native-onesignal";

import { useIsUnder13 } from "@/hooks/useKnownAge";
import { pushIdLinked, signedInToServices, signedOutOfServices, type PushIds } from "@/lib/account-services";
import { logged } from "@/lib/device-storage";
import { bugsAsFailures } from "@/lib/effects";
import { paywallRouteFor } from "@/lib/premium-intent";

export function useAccountServices(): void {
  const { isLoaded, user } = useUser();
  const { getToken } = useAuth();
  const latestToken = useEffectEvent(() => getToken());
  const isUnder13 = useIsUnder13();
  const userId = user?.id;
  const email = user?.primaryEmailAddress?.emailAddress;

  useEffect(() => {
    if (!isLoaded) return;

    let current = true;
    const isCurrent = () => current;
    if (!userId) {
      Effect.runFork(signedOutOfServices(isCurrent));
      return () => {
        current = false;
      };
    }

    let isListening = false;
    const linkChangedPushId = (state: { current: PushIds }) => {
      Effect.runFork(
        pushIdLinked(userId, isCurrent, state.current).pipe(
          bugsAsFailures,
          Effect.catch(logged("Error syncing OneSignal ID to RevenueCat:")),
        ),
      );
    };
    Effect.runFork(
      signedInToServices(
        { userId, email, getToken: () => latestToken() },
        {
          isCurrent,
          onPaywallDue: (intent) => router.push(paywallRouteFor(intent)),
          onPurchasesSignedIn: () => {
            OneSignal.User.addEventListener("change", linkChangedPushId);
            isListening = true;
          },
        },
      ),
    );

    return () => {
      current = false;
      if (isListening) OneSignal.User.removeEventListener("change", linkChangedPushId);
    };
  }, [isLoaded, userId, email, isUnder13]);
}
