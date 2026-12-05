'use strict';

const ReactNativeEnv = require('@react-native/jest-preset/jest/react-native-env.js');

const DEFAULT_DEVICE_TIME_ZONE = 'Pacific/Auckland';

function assertTimeZone(zone) {
  if (typeof zone !== 'string' || zone.trim() === '') {
    throw new Error(`deviceTimeZone must be a non-empty IANA zone, got ${String(zone)}`);
  }
  new Intl.DateTimeFormat('en-US', { timeZone: zone });
  return zone;
}

function rendersReactNativeUi(testPath) {
  return typeof testPath !== 'string' || /\.[jt]sx$/.test(testPath);
}

module.exports = class DeviceTimeZoneEnvironment extends ReactNativeEnv {
  constructor(config, context) {
    super(config, context);
    const requested = config.projectConfig.testEnvironmentOptions?.deviceTimeZone;
    const zone = assertTimeZone(
      requested ?? process.env.JEST_DEVICE_TIME_ZONE ?? DEFAULT_DEVICE_TIME_ZONE,
    );
    process.env.TZ = zone;
    if (this.global.process && this.global.process.env) {
      this.global.process.env.TZ = zone;
    }
    this.global.__MEETCAL_WARM_RN_UI__ = rendersReactNativeUi(context.testPath);
  }
};

module.exports.DEFAULT_DEVICE_TIME_ZONE = DEFAULT_DEVICE_TIME_ZONE;
module.exports.rendersReactNativeUi = rendersReactNativeUi;
