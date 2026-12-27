import { useUser } from "@clerk/expo";
import { router } from "expo-router";
import { useEffect } from "react";
import { OneSignal } from "react-native-onesignal";
import Purchases from "react-native-purchases";

import { promised } from "@/lib/effects";
import {
  confirmRevenueCatIdentity,
  forgetRevenueCatIdentity,
  hasSubscriptionEntitlement,
  paywallRouteFor,
} from "@/lib/premium-intent";
import { signedInToPurchases, signedOutOfPurchases } from "@/lib/purchases-account";
import { tagOneSignalUserAsMeetCal } from "@/utils/oneSignalAppTag";

export function useAccountServices(): void {
  const { isLoaded: isUserLoaded, user } = useUser();

  useEffect(() => {
    if (!isUserLoaded) {
      return;
    }

    let cancelled = false;
    let listenerAdded = false;

    const syncOneSignalIdToRevenueCat = async (userState?: {
      current: { externalId?: string; onesignalId?: string };
    }) => {
      const externalId =
        userState?.current.externalId ?? (await OneSignal.User.getExternalId());
      const oneSignalId =
        userState?.current.onesignalId ??
        (await OneSignal.User.getOnesignalId());

      if (!cancelled && externalId === user?.id && oneSignalId) {
        await Purchases.setAttributes({
          $onesignalUserId: oneSignalId,
        });
      }
    };

    const handleOneSignalUserChange = (state: {
      current: { externalId?: string; onesignalId?: string };
    }) => {
      syncOneSignalIdToRevenueCat(state).catch((error) => {
        console.error("Error syncing OneSignal ID to RevenueCat:", error);
      });
    };

    const syncUser = async () => {
      try {
        forgetRevenueCatIdentity();
        if (user?.id) {
          const userId = user.id;
          const customerInfo = await promised(signedInToPurchases(userId, () => !cancelled));
          if (customerInfo === null) return;
          const paywall = confirmRevenueCatIdentity(
            userId,
            hasSubscriptionEntitlement(customerInfo),
          );
          if (paywall) router.push(paywallRouteFor(paywall));

          const email = user.primaryEmailAddress?.emailAddress;
          if (email) {
            await Purchases.setEmail(email);
          }

          if (cancelled) return;
          OneSignal.User.addEventListener("change", handleOneSignalUserChange);
          listenerAdded = true;
          OneSignal.login(user.id);
          tagOneSignalUserAsMeetCal();
          if (email) {
            OneSignal.User.addEmail(email);
          }

          await syncOneSignalIdToRevenueCat();
        } else {
          OneSignal.logout();
          tagOneSignalUserAsMeetCal();
          await promised(signedOutOfPurchases(() => !cancelled));
        }
      } catch (error) {
        console.error("Error syncing authenticated user services:", error);
      }
    };

    void syncUser();

    return () => {
      cancelled = true;
      if (listenerAdded) {
        OneSignal.User.removeEventListener("change", handleOneSignalUserChange);
      }
    };
  }, [isUserLoaded, user?.id, user?.primaryEmailAddress?.emailAddress]);
}
