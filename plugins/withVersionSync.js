const { withXcodeProject } = require('@expo/config-plugins');
const path = require('path');
const fs = require('fs');

const withVersionSync = (config) => {
  return withXcodeProject(config, (config) => {
    const buildNumber = config.ios?.buildNumber ?? '1';
    const version = config.version ?? '1.0.0';
    const project = config.modResults;

    const configurations = project.pbxXCBuildConfigurationSection();
    for (const key of Object.keys(configurations)) {
      const buildSettings = configurations[key].buildSettings;
      if (!buildSettings || buildSettings.PRODUCT_BUNDLE_IDENTIFIER === undefined) {
        continue;
      }
      buildSettings.CURRENT_PROJECT_VERSION = buildNumber;
      buildSettings.MARKETING_VERSION = version;

      const infoPlist = buildSettings.INFOPLIST_FILE;
      if (typeof infoPlist === 'string') {
        const plistPath = path.join(
          config.modRequest.platformProjectRoot,
          infoPlist.replace(/"/g, '')
        );
        if (fs.existsSync(plistPath)) {
          let contents = fs.readFileSync(plistPath, 'utf8');
          contents = contents
            .replace(
              /(<key>CFBundleVersion<\/key>\s*<string>)[^<]*(<\/string>)/,
              '$1$(CURRENT_PROJECT_VERSION)$2'
            )
            .replace(
              /(<key>CFBundleShortVersionString<\/key>\s*<string>)[^<]*(<\/string>)/,
              '$1$(MARKETING_VERSION)$2'
            );
          fs.writeFileSync(plistPath, contents);
        }
      }
    }

    return config;
  });
};

module.exports = withVersionSync;
