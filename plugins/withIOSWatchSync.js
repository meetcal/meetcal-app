const { withDangerousMod } = require('@expo/config-plugins');
const path = require('path');
const fs = require('fs');

const { Paths, XcodeUtils } = require('@expo/config-plugins/build/ios');

const TEMPLATE_DIR = path.join(__dirname, 'ios-watch-sync');
const FILES = ['WatchSync.swift', 'WatchSyncModule.m'];

const withIOSWatchSync = (config) =>
  withDangerousMod(config, [
    'ios',
    async (config) => {
      const projectRoot = config.modRequest.projectRoot;
      const sourceRoot = Paths.getSourceRoot(projectRoot);
      const projectName = path.basename(sourceRoot);
      const project = XcodeUtils.getPbxproj(projectRoot);

      for (const file of FILES) {
        fs.copyFileSync(path.join(TEMPLATE_DIR, file), path.join(sourceRoot, file));
        XcodeUtils.addBuildSourceFileToGroup({
          filepath: `${projectName}/${file}`,
          groupName: projectName,
          project,
        });
      }

      XcodeUtils.addFramework({
        project,
        projectName: XcodeUtils.getProductName(project),
        framework: 'WatchConnectivity.framework',
      });

      fs.writeFileSync(Paths.getPBXProjectPath(projectRoot), project.writeSync());
      return config;
    },
  ]);

module.exports = withIOSWatchSync;
