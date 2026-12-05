const { SourceSkips } = require("expo/fingerprint");

const nativeSource = (filePath, reason) => ({ type: "dir", filePath, reasons: [reason] });

const config = {
  sourceSkips:
    SourceSkips.PackageJsonAndroidAndIosScriptsIfNotContainRun |
    SourceSkips.ExpoConfigVersions |
    SourceSkips.ExpoConfigRuntimeVersionIfString |
    SourceSkips.EasJson |
    SourceSkips.Easignore |
    SourceSkips.AutolinkingConfigPaths |
    SourceSkips.PackageJsonScriptsAll |
    SourceSkips.GitIgnore,
  extraSources: [
    nativeSource("plugins/ios-app-intents", "iOS App Intents sources"),
    nativeSource("plugins/ios-saved-widget", "iOS saved-sessions widget bridge"),
    nativeSource("targets", "iOS widget extension"),
    nativeSource("widget", "Android widget sources"),
  ],
  ignorePaths: ["targets/*/generated.entitlements"],
};

module.exports = config;
