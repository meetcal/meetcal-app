const path = require("path");
const { getSentryExpoConfig } = require("@sentry/react-native/metro");
const { withNativeOnlyResolver } = require("./metro/native-only");

const config = withNativeOnlyResolver(
  getSentryExpoConfig(__dirname, { includeWebReplay: false, includeWebFeedback: false }),
);

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
config.resolver.blockList = [
  ...[].concat(config.resolver.blockList ?? []),
  ...["web", "cli", "crates"].map((dir) => new RegExp(`^${escapeRegExp(path.join(__dirname, dir) + path.sep)}`)),
];

module.exports = config;
