import { startupTiming } from "@/lib/startup-timing";
import { currentNetworkType, deviceFacts } from "@/lib/device-facts";
import { setScreenTimingSender } from "@/lib/screen-timing";
import { ClerkProvider, useUser } from "@clerk/expo";
import { tokenCache } from "@clerk/expo/token-cache";
import { configure as configureNetInfo } from "@react-native-community/netinfo";
import {
  DarkTheme,
  DefaultTheme,
  router,
  Stack,
  ThemeProvider,
} from "expo-router";
import * as Notifications from "expo-notifications";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import * as Updates from "expo-updates";
import { PostHogProvider } from "posthog-react-native";
import { useCallback, useEffect } from "react";
import { AppState, LogBox, Platform } from "react-native";
import { OneSignal } from "react-native-onesignal";
import Purchases from "react-native-purchases";
import "react-native-reanimated";

import { PostHogScreenTracker } from "@/components/navigation/PostHogScreenTracker";
import { SplashRouteReporter } from "@/components/navigation/SplashRouteReporter";
import { WatchSync } from "@/components/navigation/WatchSync";
import {
  RootErrorBoundary,
  ScreenErrorBoundary,
} from "@/components/navigation/ScreenErrorBoundary";
import { OfflineIndicator } from "@/components/offline/OfflineIndicator";
import { ToastProvider } from "@/components/ui/Toast";
import { UpdateNotification } from "@/components/schedule/UpdateNotification";
import { SavedSessionsProvider } from "@/contexts/SavedSessionsContext";
import { SelectedMeetProvider } from "@/contexts/SelectedMeetContext";
import {
  SubscriptionProvider,
} from "@/contexts/SubscriptionContext";
import {
  ThemeProvider as CustomThemeProvider,
  useTheme,
} from "@/contexts/ThemeContext";
import { posthog } from "@/lib/posthog";
import { signInToPurchases, signOutOfPurchases } from "@/lib/purchases-account";
import {
  getNotificationDeepLink,
  getOneSignalDeepLink,
  normalizeDeepLinkHref,
  openExternalLink,
} from "@/utils/deepLinks";
import { tagOneSignalUserAsMeetCal } from "@/utils/oneSignalAppTag";
import * as Sentry from '@sentry/react-native';
import { refreshAuthCacheForVerifiedUser } from "@/lib/authCache";
import { useDataWidgetRefresh } from "@/hooks/useDataWidgetRefresh";
import { useServerDataAccess } from "@/hooks/useServerDataAccess";
import { useSiriToken } from "@/hooks/useSiriToken";
import { isNetworkAvailable } from "@/lib/networkUtils";
import { checkOnboardingComplete } from "@/lib/onboarding";
import { isMaestroE2E } from "@/lib/e2e";
import { ROOT_STACK_SETTINGS } from "@/lib/root-navigation";
import { splashGate } from "@/lib/startup-splash";
import { usesNativeTabs } from "@/lib/tab-bar-layout";
import {
  confirmRevenueCatIdentity,
  forgetRevenueCatIdentity,
  hasSubscriptionEntitlement,
  paywallRouteFor,
} from "@/lib/premium-intent";

export const unstable_settings = ROOT_STACK_SETTINGS;

const SENTRY_ENVIRONMENT =
  process.env.EXPO_PUBLIC_SENTRY_ENVIRONMENT ??
  (__DEV__ ? "development" : "production");
const SENTRY_TRACES_SAMPLE_RATE = __DEV__ ? 1.0 : 0;
const SENTRY_PROFILES_SAMPLE_RATE = __DEV__ ? 1.0 : 0;
const SENTRY_REPLAYS_SESSION_SAMPLE_RATE = __DEV__ ? 1.0 : 0;
const SENTRY_REPLAYS_ON_ERROR_SAMPLE_RATE = __DEV__ ? 1.0 : 0;
const DEFAULT_SENTRY_DSN =
  'https://a1b2ad477f94d131253b40d07c40c690@o4510884729847808.ingest.us.sentry.io/4510884731158528';
const SENTRY_DSN = process.env.EXPO_PUBLIC_SENTRY_DSN || DEFAULT_SENTRY_DSN;

Sentry.init({
  dsn: SENTRY_DSN,
  environment: SENTRY_ENVIRONMENT,
  sendDefaultPii: false,
  enableLogs: false,
  tracesSampleRate: SENTRY_TRACES_SAMPLE_RATE,
  profilesSampleRate: SENTRY_PROFILES_SAMPLE_RATE,
  replaysSessionSampleRate: SENTRY_REPLAYS_SESSION_SAMPLE_RATE,
  replaysOnErrorSampleRate: SENTRY_REPLAYS_ON_ERROR_SAMPLE_RATE,
  replaysSessionQuality: __DEV__ ? "medium" : "low",
  enableAutoPerformanceTracing: __DEV__,
  enableAutoSessionTracking: __DEV__,
  enableAppStartTracking: __DEV__,
  enableNativeFramesTracking: __DEV__,
  enableStallTracking: __DEV__,
  enableAppHangTracking: false,
  attachScreenshot: false,
  attachViewHierarchy: false,
  enableCaptureFailedRequests: false,
  maxCacheItems: __DEV__ ? 30 : 10,
  maxQueueSize: __DEV__ ? 30 : 10,
  shutdownTimeout: __DEV__ ? 2000 : 500,
  integrations: __DEV__
    ? [Sentry.mobileReplayIntegration(), Sentry.feedbackIntegration()]
    : [],
  beforeBreadcrumb(breadcrumb) {
    if (__DEV__ && breadcrumb.category === 'console') {
      return null;
    }
    return breadcrumb;
  },
  beforeSend(event) {
    if (__DEV__) {
      return null;
    }
    return event;
  },

});

const REVENUECAT_IOS_KEY = process.env.EXPO_PUBLIC_REVENUECAT_API_KEY_IOS!;
const REVENUECAT_ANDROID_KEY =
  process.env.EXPO_PUBLIC_REVENUECAT_API_KEY_ANDROID!;

if (!REVENUECAT_IOS_KEY || !REVENUECAT_ANDROID_KEY) {
  throw new Error("RevenueCat API keys are required");
}

SplashScreen.preventAutoHideAsync().catch(() => undefined);
splashGate.arm(() => SplashScreen.hideAsync());

startupTiming.setFlags({
  platform: Platform.OS,
  nativeTabs: usesNativeTabs(Platform.OS, Platform.Version, isMaestroE2E()),
  updateLaunch: Updates.isEnabled && !Updates.isEmbeddedLaunch,
  appStateAtStart: AppState.currentState ?? "unknown",
  ...deviceFacts(),
});
void currentNetworkType().then((networkType) => startupTiming.setFlags({ networkType }));
{
  const backgroundWatch = AppState.addEventListener("change", (state) => {
    if (startupTiming.isSent()) {
      backgroundWatch.remove();
      return;
    }
    if (state === "background") startupTiming.overrideFlags({ backgrounded: true });
  });
}
startupTiming.begin((event, properties) => {
  if (__DEV__) console.info("[perf] startup timing", properties);
  posthog
    .ready()
    .then(() => posthog.capture(event, properties))
    .catch(() => undefined);
});

setScreenTimingSender((event, properties) => {
  if (__DEV__) console.info("[perf] screen timing", properties);
  const { deviceModel, deviceMemoryMb } = deviceFacts();
  posthog
    .ready()
    .then(() => currentNetworkType())
    .then((networkType) =>
      posthog.capture(event, {
        ...properties,
        platform: Platform.OS,
        device_model: deviceModel,
        device_memory_mb: deviceMemoryMb,
        network_type: networkType,
      }),
    )
    .catch(() => undefined);
});

if (isMaestroE2E()) LogBox.ignoreAllLogs();

const REACHABILITY_TIMEOUT_MS = 3000;

const PUSH_PERMISSION_PROMPT_DELAY_MS = 8000;

configureNetInfo({
  reachabilityUrl: "https://clients3.google.com/generate_204",
  reachabilityRequestTimeout: REACHABILITY_TIMEOUT_MS,
  reachabilityShortTimeout: REACHABILITY_TIMEOUT_MS,
  useNativeReachability: true,
});

const ONESIGNAL_APP_ID =
  process.env.EXPO_PUBLIC_ONESIGNAL_APP_ID ??
  "184c93ff-546a-4db8-945c-203091782fc9";

try {
  if (Platform.OS === "ios") {
    Purchases.configure({ apiKey: REVENUECAT_IOS_KEY });
  } else if (Platform.OS === "android") {
    Purchases.configure({ apiKey: REVENUECAT_ANDROID_KEY, appUserID: null });
  }
  if (__DEV__) {
    Purchases.setLogLevel(Purchases.LOG_LEVEL.DEBUG).catch(() => undefined);
  }
} catch (error) {
  console.warn("RevenueCat initialization error:", error);
}
try {
  OneSignal.initialize(ONESIGNAL_APP_ID);
  tagOneSignalUserAsMeetCal();
} catch (error) {
  console.warn("OneSignal initialization error:", error);
}

export const ErrorBoundary = RootErrorBoundary;

export default Sentry.wrap(function RootLayout() {
  return (
    <CustomThemeProvider>
      <ClerkProvider
        publishableKey={process.env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY!}
        tokenCache={tokenCache}
      >
        <PostHogProvider
          client={posthog}
          autocapture={{ captureScreens: false }}
        >
          <SubscriptionProvider>
            <SelectedMeetProvider>
              <SavedSessionsProvider>
                <RootLayoutContent />
              </SavedSessionsProvider>
            </SelectedMeetProvider>
          </SubscriptionProvider>
        </PostHogProvider>
      </ClerkProvider>
    </CustomThemeProvider>
  );
});

function RootLayoutContent() {
  const { currentTheme } = useTheme();
  const {
    isLoaded: isUserLoaded,
    user,
  } = useUser();

  useDataWidgetRefresh();

  useServerDataAccess();

  useSiriToken();

  useEffect(() => {
    if (!isUserLoaded || !user?.id) return;
    const userId = user.id;
    void refreshAuthCacheForVerifiedUser(userId, isNetworkAvailable);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        void refreshAuthCacheForVerifiedUser(userId, isNetworkAvailable);
      }
    });
    return () => subscription.remove();
  }, [isUserLoaded, user?.id]);

  const openDeepLink = useCallback((value: string | null) => {
    if (!value) return;

    const href = normalizeDeepLinkHref(value);
    if (href) {
      router.push(href);
      return;
    }

    void openExternalLink(value).catch((error) => {
      console.warn("[DeepLinks] Failed to open external link:", error);
    });
  }, []);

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
          const customerInfo = await signInToPurchases(userId, () => !cancelled);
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
          await signOutOfPurchases(() => !cancelled);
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

  useEffect(() => {
    let cancelled = false;
    const onboardingDoneAtLaunch = checkOnboardingComplete();
    const requestPermissionAfterFirstPaint = setTimeout(() => {
      void onboardingDoneAtLaunch.then((completed) => {
        if (cancelled || !completed) return;
        OneSignal.Notifications.requestPermission(false).catch((error) => {
          console.warn("OneSignal permission request failed:", error);
        });
      });
    }, PUSH_PERMISSION_PROMPT_DELAY_MS);

    return () => {
      cancelled = true;
      clearTimeout(requestPermissionAfterFirstPaint);
    };
  }, []);

  useEffect(() => {
    const handleOneSignalClick = (event: unknown) => {
      openDeepLink(getOneSignalDeepLink(event));
    };

    OneSignal.Notifications.addEventListener("click", handleOneSignalClick);

    return () => {
      OneSignal.Notifications.removeEventListener("click", handleOneSignalClick);
    };
  }, [openDeepLink]);

  useEffect(() => {
    const subscription = Notifications.addNotificationResponseReceivedListener(
      (response) => {
        openDeepLink(
          getNotificationDeepLink(response.notification.request.content.data),
        );
      },
    );

    const lastResponse = Notifications.getLastNotificationResponse();
    if (lastResponse) {
      openDeepLink(
        getNotificationDeepLink(lastResponse.notification.request.content.data),
      );
      Notifications.clearLastNotificationResponse();
    }

    return () => {
      subscription.remove();
    };
  }, [openDeepLink]);

  return (
    <ThemeProvider value={currentTheme === "dark" ? DarkTheme : DefaultTheme}>
      <ToastProvider>
        <UpdateNotification />
        <OfflineIndicator />
        <PostHogScreenTracker />
        <SplashRouteReporter />
        <WatchSync />
        <Stack
          screenOptions={{ headerShown: false }}
          unstable_screenErrorBoundary={ScreenErrorBoundary}
        >
          <Stack.Screen name="(tabs)" options={{ animation: "none" }} />
          <Stack.Screen name="(auth)" />
          <Stack.Screen name="schedule-toolbar/offline-data" />
          <Stack.Screen name="schedule-toolbar/profile" />
          <Stack.Screen name="schedule-toolbar/widget-settings" />
          <Stack.Screen name="schedule-toolbar/submit-meet" />
        </Stack>
        <StatusBar style={currentTheme === "dark" ? "light" : "dark"} />
      </ToastProvider>
    </ThemeProvider>
  );
}
