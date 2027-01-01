const CALENDAR_PERMISSION =
  "MeetCal adds the sessions you choose to your calendar, with a reminder before each one, and updates those events when a session's time changes. MeetCal only reads back the events it created; it does not read your other events.";

const ANDROID_NOTIFICATION_ICON = './assets/images/ic_stat_meetcal_android.png';

export default ({ config }) => ({
  name: 'MeetCal',
  slug: 'meetcal',
  version: '6.5.0',
  orientation: 'portrait',
  userInterfaceStyle: 'automatic',
  splash: {
    image: './assets/images/MeetCal.png',
    resizeMode: 'contain',
    backgroundColor: '#ffffff'
  },
  assetBundlePatterns: [
    '**/*'
  ],
  ios: {
    supportsTablet: false,
    bundleIdentifier: 'com.memohnsen.meetcal',
    appleTeamId: 'HCK9FFW6UX',
    buildNumber: '1',
    entitlements: {
      'aps-environment': 'production',
      'com.apple.developer.declared-age-range': true,
      'com.apple.security.application-groups': [
        'group.com.memohnsen.meetcal',
        'group.com.memohnsen.meetcal.onesignal'
      ]
    },
    config: {
      usesNonExemptEncryption: false
    },
    infoPlist: {
      UIBackgroundModes: ["remote-notification"],
      MeetCalConvexURL: process.env.EXPO_PUBLIC_CONVEX_URL ?? '',
    },
    icon: './assets/images/liquid-glass.icon',
  },
  android: {
    adaptiveIcon: {
      foregroundImage: './assets/images/ic_launcher_foreground.png',
      backgroundColor: '#ffffff'
    },
    package: 'com.memohnsen.meetcal',
    versionCode: 1,
    permissions: [
      "READ_CALENDAR",
      "WRITE_CALENDAR",
      "android.permission.SCHEDULE_EXACT_ALARM",
    ]
  },
  web: {
    favicon: './assets/favicon.png'
  },
  plugins: [
    './plugins/withVersionSync',
    [
      'onesignal-expo-plugin',
      {
        mode: 'production',
        iPhoneDeploymentTarget: '18.0',
        disableLocation: true,
        smallIcons: [ANDROID_NOTIFICATION_ICON],
      }
    ],
    ['expo-notifications', { icon: ANDROID_NOTIFICATION_ICON }],
    [
      'expo-calendar',
      { calendarPermission: CALENDAR_PERMISSION, remindersPermission: false },
    ],
    './plugins/withOneSignalSuppressLaunchURLs',
    'expo-font',
    'expo-localization',
    'expo-router',
    'expo-secure-store',
    'expo-sharing',
    'expo-splash-screen',
    'expo-status-bar',
    'expo-web-browser',
    '@clerk/expo',
    '@clerk/expo-native-components',
    [
      'expo-build-properties',
      {
        ios: {
          deploymentTarget: '18.0',
          useFrameworks: 'static',
        },
        android: {
          compileSdkVersion: 37,
          targetSdkVersion: 36,
          buildToolsVersion: '37.0.0',
          minSdkVersion: 24,
          ndkVersion: '27.1.12297006',
        },
      },
    ],
    './plugins/withWatchTargets',
    [
      '@bacons/apple-targets/app.plugin',
      { root: 'targets', match: '!(MeetCalComplications)' },
    ],
    './plugins/withAndroidSavedWidget',
    './plugins/withIOSSavedWidget',
    './plugins/withIOSWatchSync',
    [
      '@sentry/react-native',
      {
        url: "https://sentry.io/",
        project: "react-native",
        organization: "meetcal-llc"
      }
    ],
    './plugins/withIOSAppIntents'
  ],
  experiments: {
    typedRoutes: true,
  },
  extra: {
    eas: {
      projectId: 'a0017b93-a31e-42b1-b36a-11cb5eedf11f'
    },
    EXPO_PUBLIC_REVENUECAT_API_KEY_IOS: undefined,
    EXPO_PUBLIC_REVENUECAT_API_KEY_ANDROID: undefined,
    EXPO_PUBLIC_ONESIGNAL_APP_ID: undefined,
  },
  scheme: 'meetcal',
  owner: 'memohnsen',
  runtimeVersion: { policy: "fingerprint" },
  updates: {
    url: 'https://u.expo.dev/a0017b93-a31e-42b1-b36a-11cb5eedf11f',
    enabled: true,
    fallbackToCacheTimeout: 0
  }
});
