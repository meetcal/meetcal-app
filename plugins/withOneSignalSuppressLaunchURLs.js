const { AndroidConfig, withAndroidManifest, withInfoPlist } = require('@expo/config-plugins');

const IOS_SUPPRESS_LAUNCH_URLS_KEY = 'OneSignal_suppress_launch_urls';
const ANDROID_SUPPRESS_LAUNCH_URLS_KEY = 'com.onesignal.suppressLaunchURLs';

function setSuppressLaunchURLsInfoPlist(infoPlist) {
  return { ...infoPlist, [IOS_SUPPRESS_LAUNCH_URLS_KEY]: true };
}

function setSuppressLaunchURLsManifest(androidManifest) {
  const application = AndroidConfig.Manifest.getMainApplicationOrThrow(androidManifest);
  AndroidConfig.Manifest.addMetaDataItemToMainApplication(
    application,
    ANDROID_SUPPRESS_LAUNCH_URLS_KEY,
    'true',
  );
  return androidManifest;
}

const withOneSignalSuppressLaunchURLs = (config) => {
  config = withInfoPlist(config, (config) => {
    config.modResults = setSuppressLaunchURLsInfoPlist(config.modResults);
    return config;
  });
  return withAndroidManifest(config, (config) => {
    config.modResults = setSuppressLaunchURLsManifest(config.modResults);
    return config;
  });
};

module.exports = withOneSignalSuppressLaunchURLs;
module.exports.IOS_SUPPRESS_LAUNCH_URLS_KEY = IOS_SUPPRESS_LAUNCH_URLS_KEY;
module.exports.ANDROID_SUPPRESS_LAUNCH_URLS_KEY = ANDROID_SUPPRESS_LAUNCH_URLS_KEY;
module.exports.setSuppressLaunchURLsInfoPlist = setSuppressLaunchURLsInfoPlist;
module.exports.setSuppressLaunchURLsManifest = setSuppressLaunchURLsManifest;
