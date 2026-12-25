const path = require('path');
const { withXcodeProjectBeta } = require('@bacons/apple-targets/build/with-bacons-xcode');
const { default: withTarget } = require('@bacons/apple-targets/build/with-widget');

const { PBXFileReference } = require(
  require.resolve('@bacons/xcode', { paths: [require.resolve('@bacons/apple-targets/app.plugin')] }),
);

const WATCH_APP = 'MeetCalWatch';
const COMPLICATIONS = 'MeetCalComplications';
const EMBED_PHASE = 'Embed Foundation Extensions';

const WATCH_STATE_SOURCES = [
  'targets/SavedWidget/MeetCalSharedModels.swift',
  'targets/SavedWidget/MeetCalPlatforms.swift',
];

const SHARED_SOURCES = {
  [WATCH_APP]: [
    ...WATCH_STATE_SOURCES,
    'plugins/ios-app-intents/SharedStore.swift',
    'plugins/ios-app-intents/MeetCalAPI.swift',
    'plugins/ios-app-intents/MeetSchedule.swift',
  ],
  [COMPLICATIONS]: [...WATCH_STATE_SOURCES, `targets/${WATCH_APP}/Shared/WatchSyncModels.swift`],
};

function targetNamed(project, name) {
  const target = project.rootObject.props.targets.find((candidate) => candidate.props.name === name);
  if (!target) throw new Error(`withWatchTargets: the ${name} target is missing from the Xcode project`);
  return target;
}

function fileReference(project, file) {
  const filePath = `../${file}`;
  for (const object of project.values()) {
    if (PBXFileReference.is(object) && object.props.path === filePath) return object;
  }
  return PBXFileReference.create(project, {
    lastKnownFileType: 'sourcecode.swift',
    name: path.basename(file),
    path: filePath,
    sourceTree: 'SOURCE_ROOT',
  });
}

function assertComplicationsEmbedded(project) {
  const complications = targetNamed(project, COMPLICATIONS);
  const embedPhase = targetNamed(project, WATCH_APP).props.buildPhases.find(
    (phase) => phase.props.name === EMBED_PHASE,
  );
  const isEmbedded = embedPhase?.props.files.some(
    (file) => file.props.fileRef === complications.props.productReference,
  );
  if (!isEmbedded) {
    throw new Error(`withWatchTargets: ${COMPLICATIONS} is not embedded in ${WATCH_APP}`);
  }
}

const withSharedSources = (config) =>
  withXcodeProjectBeta(config, (config) => {
    const project = config.modResults;
    for (const [name, files] of Object.entries(SHARED_SOURCES)) {
      const target = targetNamed(project, name);
      const sources = target.getSourcesBuildPhase();
      for (const file of files) sources.ensureFile({ fileRef: fileReference(project, file) });
      target.setBuildSetting('MEETCAL_CONVEX_URL', config.ios?.infoPlist?.MeetCalConvexURL ?? '');
    }
    assertComplicationsEmbedded(project);
    return config;
  });

const withComplicationsAfterWatchApp = (config) => {
  const directory = path.join('targets', COMPLICATIONS);
  const configPath = path.join(__dirname, '..', directory, 'expo-target.config.js');
  return withTarget(config, {
    appleTeamId: config.ios?.appleTeamId,
    ...require(configPath),
    directory,
    configPath,
  });
};

const withWatchTargets = (config) => withComplicationsAfterWatchApp(withSharedSources(config));

module.exports = withWatchTargets;
