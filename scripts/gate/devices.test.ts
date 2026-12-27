import { readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import packageFile from '../../package.json';
import { trackedFiles } from '../check/repository-files';
import routesFile from './device-routes.json';
import { deviceRunProblems, readDeviceRoutes, readDeviceRun, requiredPlatforms, type DeviceRun } from './devices';

const routes = readDeviceRoutes(routesFile);
const ROOT = join(__dirname, '..', '..');

const convexImportsOf = (path: string): string[] =>
  [...readFileSync(join(ROOT, path), 'utf8').matchAll(/^(?:import|export)\s+(?!type\b)[^;'"]*from ['"](\.{1,2}\/[^'"]+)['"]/gm)]
    .map(([, specifier]) => `${relative(ROOT, resolve(ROOT, path, '..', specifier ?? ''))}.ts`)
    .filter((imported) => imported.startsWith('convex/lib/'));

const convexModulesTheAppImports = (): string[] => {
  const found = new Set<string>();
  const appFiles = trackedFiles(ROOT).filter((path) => /^src\/(?!test-support\/).*\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path));
  const waiting = appFiles.flatMap(convexImportsOf);
  for (const path of waiting) {
    if (found.has(path)) continue;
    found.add(path);
    waiting.push(...convexImportsOf(path));
  }
  return [...found].sort();
};

const head = 'head-1';
const onTheMacBook: DeviceRun = {
  head,
  platform: 'ios',
  host: 'macbook',
  device: 'iPhone 18 Pro',
  command: 'bun run maestro:test',
  status: 0,
  finishedAt: '2026-12-27T00:00:00.000Z',
  localHostsUnavailable: null,
};
const problems = (run: DeviceRun | null) => deviceRunProblems(run, 'ios', head, routes);

describe('requiredPlatforms', () => {
  it('verifies shared app code on Android', () => {
    expect(requiredPlatforms(['src/app/index.tsx', 'assets/icon.png', 'metro.config.js'])).toEqual(['android']);
    expect(requiredPlatforms(['widget/java/WidgetRows.kt', 'plugins/withAndroidSavedWidget.js'])).toEqual(['android']);
  });

  it('still needs iOS for Apple code, which Android evidence never replaces', () => {
    for (const path of ['targets/SavedWidget/SavedWidget.swift', 'plugins/ios-app-intents/MeetCalAPI.swift', 'plugins/withWatchTargets.js', 'src/components/ui/IconSymbol.ios.tsx']) {
      expect(requiredPlatforms([path])).toEqual(['ios']);
      expect(requiredPlatforms([path, 'src/app/index.tsx'])).toEqual(['android', 'ios']);
    }
  });

  it('sends the Siri, Watch and iOS icon files of the shared folders to iOS', () => {
    for (const path of ['src/hooks/useSiriToken.ts', 'src/lib/siri-token.ts', 'src/utils/watchBridge.ts', 'src/components/navigation/WatchSync.tsx', 'src/utils/appIntents.ts', 'assets/images/liquid-glass.icon/icon.json']) {
      expect(requiredPlatforms([path])).toEqual(['ios']);
    }
  });

  it('needs a device for every Convex module the app is built from, and for no other', () => {
    const shipped = convexModulesTheAppImports();
    expect(shipped).toContain('convex/lib/lifterKeys.ts');
    expect(trackedFiles(ROOT).filter((path) => path.startsWith('convex/') && requiredPlatforms([path]).length > 0)).toEqual(shipped);
  });

  it('needs both for what goes into both native builds', () => {
    for (const path of ['bun.lock', 'app.config.js', 'plugins/withVersionSync.js']) expect(requiredPlatforms([path])).toEqual(['android', 'ios']);
  });

  it('needs no device for code the app does not ship', () => {
    expect(requiredPlatforms(['src/utils/time.test.ts', 'src/test-support/async.ts', 'scripts/gate.ts', 'convex/meets.ts', 'web/src/main.rs', 'docs/testing.md'])).toEqual([]);
  });
});

describe('deviceRunProblems', () => {
  it('passes a run of the same commit on a listed host', () => {
    expect(problems(readDeviceRun(JSON.parse(JSON.stringify(onTheMacBook))))).toEqual([]);
  });

  it('blocks a missing or unreadable run and names the hosts in order', () => {
    expect(problems(null)).toEqual(['No ios device run is recorded for head-1: run it on macbook, then amp-mac-satellite']);
    expect(readDeviceRun({ ...onTheMacBook, status: undefined })).toBeNull();
  });

  it('blocks a run of another commit, on an unlisted host, for the other platform, or that failed', () => {
    expect(problems({ ...onTheMacBook, head: 'head-0' })).toEqual(['The ios device ran head-0, not head-1']);
    for (const host of ['macmini', 'macmini-android']) expect(problems({ ...onTheMacBook, host })).toEqual([`${host} is not a host for ios: use macbook, then amp-mac-satellite`]);
    expect(problems({ ...onTheMacBook, platform: 'android' })).toEqual(['The recorded run is for android, not ios']);
    expect(problems({ ...onTheMacBook, status: 1 })).toEqual(['The ios device run failed (1)']);
  });

  it('takes Android from the macmini orb, then its runner, then the MacBook, and never from a satellite', () => {
    const onAndroid: DeviceRun = { ...onTheMacBook, platform: 'android', host: 'macmini', device: 'Pixel', command: 'bun run android' };
    const androidProblems = (run: DeviceRun | null) => deviceRunProblems(run, 'android', head, routes);
    expect(androidProblems(onAndroid)).toEqual([]);
    for (const host of ['macmini-android', 'macbook']) expect(androidProblems({ ...onAndroid, host })).toEqual([]);
    expect(androidProblems(null)).toEqual(['No android device run is recorded for head-1: run it on macmini, then macmini-android, then macbook']);
    expect(androidProblems({ ...onAndroid, host: 'amp-mac-satellite', localHostsUnavailable: 'Both are offline' })).toEqual(['amp-mac-satellite is not a host for android: use macmini, then macmini-android, then macbook']);
  });

  it('refuses a command that runs only on the other platform, whatever platform was claimed', () => {
    const { scripts } = packageFile;
    const iosScripts = Object.entries(scripts).filter(([, script]) => script.includes('--platform ios')).map(([name]) => name);
    const iosTasks = [...readFileSync(join(ROOT, 'mise.toml'), 'utf8').matchAll(/^\[tasks\."(app:[^"]+)"\]\n(?:description = .*\n)?run = "bun run ([^" ]+)/gm)]
      .filter(([, , script]) => iosScripts.includes(script ?? ''))
      .map(([, task]) => task);
    expect(iosTasks).toEqual(expect.arrayContaining(['app:start', 'app:maestro']));
    expect(iosScripts).toEqual(expect.arrayContaining(['start', 'ios', 'maestro:test']));
    for (const command of [...iosScripts.flatMap((name) => [`bun run ${name}`, `bun ${name}`]), ...iosTasks.map((name) => `mise run ${name}`)]) {
      expect(deviceRunProblems({ ...onTheMacBook, platform: 'android', command }, 'android', head, routes)).toEqual([`"${command}" does not run on android`]);
      expect(problems({ ...onTheMacBook, command })).toEqual([]);
    }
    for (const command of ['bun run web', 'mise run app:web']) expect(problems({ ...onTheMacBook, command })).toEqual([`"${command}" does not run on ios`]);
    expect(problems({ ...onTheMacBook, command: 'bun run android' })).toEqual(['"bun run android" does not run on ios']);
    expect(problems({ ...onTheMacBook, device: ' ' })).toEqual(['The ios run does not name its device and command']);
  });

  it('takes a satellite run only with the reason the MacBook could not run it', () => {
    const onASatellite = { ...onTheMacBook, host: 'amp-mac-satellite' };
    expect(problems(onASatellite)).toEqual(['amp-mac-satellite is the last resort for ios: say why macbook could not run it']);
    expect(problems({ ...onASatellite, localHostsUnavailable: ' ' })).toHaveLength(1);
    expect(problems({ ...onASatellite, localHostsUnavailable: 'The MacBook is not connected' })).toEqual([]);
  });
});
