import { isRecord } from '../check/is-record';

const DEVICE_PLATFORMS = ['android', 'ios'] as const;
export type DevicePlatform = (typeof DEVICE_PLATFORMS)[number];
export const isDevicePlatform = (value: unknown): value is DevicePlatform => DEVICE_PLATFORMS.some((platform) => platform === value);

type DeviceRoute = { host: string; lastResort: boolean };
export type DeviceRoutes = Readonly<Record<DevicePlatform, readonly DeviceRoute[]>>;

export type DeviceRun = {
  platform: DevicePlatform;
  host: string;
  device: string;
  head: string;
  command: string;
  status: number;
  finishedAt: string;
  localHostsUnavailable: string | null;
};

const CONVEX_MODULES_IN_THE_APP = /^convex\/lib\/(?:attempts|dates|groupBy|lifterKeys|names|performances|requestLimits|savedSessionWrites)\.ts$/;
const SHIPS_IN_THE_APP = /^(?:(?:src|assets|plugins|targets|widget|metro|patches)\/|(?:app\.config|metro\.config|babel\.config)\.js$|bun\.lock$)/;
const NEVER_SHIPS = /\.test\.[jt]sx?$|\.md$|^src\/test-support\//;
const ANDROID_ONLY = /^widget\/|^plugins\/withAndroid|\.android\.[jt]sx?$/;
const APPLE_ONLY = /^targets\/|^src\/.*(?:[sS]iri|[wW]atch|appIntents)[^/]*$|^assets\/images\/(?:liquid-glass\.icon\/|ios_)|^plugins\/(?:ios-|withIOS|withWatch)|\.ios\.[jt]sx?$/;
const BUILDS_BOTH_NATIVE_APPS = /^(?:plugins|patches)\/|^(?:app\.config\.js|bun\.lock)$/;

const platformsOf = (path: string): readonly DevicePlatform[] => {
  if (ANDROID_ONLY.test(path)) return ['android'];
  if (APPLE_ONLY.test(path)) return ['ios'];
  return BUILDS_BOTH_NATIVE_APPS.test(path) ? DEVICE_PLATFORMS : ['android'];
};

export const requiredPlatforms = (changed: readonly string[]): DevicePlatform[] => {
  const needed = new Set(changed.filter((path) => (SHIPS_IN_THE_APP.test(path) || CONVEX_MODULES_IN_THE_APP.test(path)) && !NEVER_SHIPS.test(path)).flatMap(platformsOf));
  return DEVICE_PLATFORMS.filter((platform) => needed.has(platform));
};

const RUNS_ELSEWHERE: Readonly<Record<DevicePlatform, RegExp>> = {
  android: /\bbun (?:run )?(?:start|dev|ios|web|maestro:\S+)|\bapp:(?:start|dev|ios|web|maestro)\b|\bxcrun\b/,
  ios: /\bbun (?:run )?(?:android|web)\b|\bapp:(?:android|web)\b|\badb\b/,
};
const runsElsewhere = (platform: DevicePlatform, command: string) => RUNS_ELSEWHERE[platform].test(command);

const isDeviceRoute = (value: unknown): value is DeviceRoute => isRecord(value) && typeof value.host === 'string' && value.host !== '' && typeof value.lastResort === 'boolean';

const routesOf = (value: unknown): DeviceRoute[] => {
  if (!Array.isArray(value) || !value.every(isDeviceRoute)) throw new Error('scripts/gate/device-routes.json must list { host, lastResort } for ios and android');
  return value;
};

export const readDeviceRoutes = (value: unknown): DeviceRoutes => {
  const platforms = isRecord(value) ? value : {};
  return { ios: routesOf(platforms.ios), android: routesOf(platforms.android) };
};

export const readDeviceRun = (value: unknown): DeviceRun | null => {
  if (!isRecord(value)) return null;
  const { platform, host, device, head, command, status, finishedAt, localHostsUnavailable } = value;
  if (!isDevicePlatform(platform) || typeof host !== 'string' || typeof device !== 'string' || typeof head !== 'string') return null;
  if (typeof command !== 'string' || typeof status !== 'number' || typeof finishedAt !== 'string') return null;
  if (localHostsUnavailable !== null && typeof localHostsUnavailable !== 'string') return null;
  return { platform, host, device, head, command, status, finishedAt, localHostsUnavailable };
};

export const deviceRunProblems = (run: DeviceRun | null, platform: DevicePlatform, head: string, routes: DeviceRoutes): string[] => {
  const hosts = routes[platform].map(({ host }) => host).join(', then ');
  if (run === null) return [`No ${platform} device run is recorded for ${head}: run it on ${hosts}`];
  if (run.platform !== platform) return [`The recorded run is for ${run.platform}, not ${platform}`];
  if (run.head !== head) return [`The ${platform} device ran ${run.head}, not ${head}`];
  const route = routes[platform].find(({ host }) => host === run.host);
  if (route === undefined) return [`${run.host} is not a host for ${platform}: use ${hosts}`];
  if (route.lastResort && !run.localHostsUnavailable?.trim()) return [`${run.host} is the last resort for ${platform}: say why ${hosts.split(', then ')[0]} could not run it`];
  if (!run.device.trim() || !run.command.trim()) return [`The ${platform} run does not name its device and command`];
  if (runsElsewhere(platform, run.command)) return [`"${run.command}" does not run on ${platform}`];
  return run.status === 0 ? [] : [`The ${platform} device run failed (${run.status})`];
};
