const METADATA_URL = 'https://www.meetcal.app/.well-known/oauth-protected-resource/mcp';
const RELEASES_URL = 'https://api.github.com/repos/meetcal/meetcal-app/releases?per_page=100';
const REQUEST_TIMEOUT_MS = 20_000;
const WORKER_ASSET = 'report-worker-linux-arm64';
const CLI_RELEASE_TAG = /^cli-v(\d+\.\d+\.\d+)$/;

type Release = { version: string; hasWorker: boolean };
type Verdict = { ok: boolean; message: string };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const parts = (version: string): number[] => version.split('.').map(Number);

const isOlder = (a: string, b: string): boolean => {
  const newer = parts(b);
  const difference = parts(a).map((part, index) => part - (newer[index] ?? 0)).find((step) => step !== 0);
  return difference !== undefined && difference < 0;
};

const hasWorkerAsset = ({ assets }: Record<string, unknown>): boolean => Array.isArray(assets) && assets.some((asset: unknown) => isRecord(asset) && asset.name === WORKER_ASSET);

export const newestCliRelease = (releases: unknown): Release => {
  if (!Array.isArray(releases)) throw new Error('GitHub answered no list of releases');
  const published = releases.flatMap((release: unknown): Release[] => {
    if (!isRecord(release) || release.draft === true || release.prerelease === true || typeof release.tag_name !== 'string') return [];
    const version = CLI_RELEASE_TAG.exec(release.tag_name)?.[1];
    return version === undefined ? [] : [{ version, hasWorker: hasWorkerAsset(release) }];
  });
  const [first, ...rest] = published;
  if (first === undefined) throw new Error('GitHub lists no cli-v release');
  return rest.reduce((newest, release) => (isOlder(newest.version, release.version) ? release : newest), first);
};

export const installedWorkerVersion = (metadata: unknown): string | null => {
  if (!isRecord(metadata) || !Array.isArray(metadata.authorization_servers)) throw new Error('The hosted MCP server answered no resource metadata');
  const version = metadata.report_worker_version;
  return typeof version === 'string' && /^\d+\.\d+\.\d+/.test(version) ? version : null;
};

const howToInstall = ({ version, hasWorker }: Release): string =>
  hasWorker
    ? `Install it: in cli/, mise run install-report-worker -- ${version} --prod (cli/docs/releasing.md).`
    : `CLI ${version} was released without a report worker: install the next release's, or build one in cli/ with mise run build-report-worker, then mise run install-report-worker -- ${version} --file dist/${WORKER_ASSET} --prod (docs/backend.md).`;

export const reportWorkerVerdict = (installed: string | null, release: Release): Verdict => {
  const newest = release.version;
  const install = howToInstall(release);
  if (installed === null) return { ok: false, message: `Production names no report worker version; the newest CLI release is ${newest}. ${install}` };
  const [released = installed] = installed.split(/[-+]/);
  if (isOlder(released, newest)) return { ok: false, message: `Production runs the report worker of CLI ${installed}; the newest CLI release is ${newest}. ${install}` };
  return { ok: true, message: `Production runs the report worker of CLI ${installed}; the newest CLI release is ${newest}.` };
};

const readJson = async (url: string, headers: Record<string, string> = {}): Promise<unknown> => {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.json();
};

const runAsScript = async () => {
  const token = process.env.GITHUB_TOKEN;
  const [metadata, releases] = await Promise.all([readJson(METADATA_URL), readJson(RELEASES_URL, token ? { authorization: `Bearer ${token}` } : {})]);
  const { ok, message } = reportWorkerVerdict(installedWorkerVersion(metadata), newestCliRelease(releases));
  if (ok) return console.log(message);
  console.error(message);
  process.exit(1);
};

if (process.argv[1]?.endsWith('report-worker.ts')) {
  runAsScript().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
