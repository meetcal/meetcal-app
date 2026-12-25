import { installedWorkerVersion, newestCliRelease, reportWorkerVerdict } from './report-worker';

const metadata = (extra: object) => ({ resource: 'https://www.meetcal.app/mcp', authorization_servers: ['https://www.meetcal.app'], ...extra });

describe('the hosted report worker and the newest CLI release', () => {
  it('finds the newest published CLI release by version, whatever order GitHub lists them in', () => {
    const releases = [
      { tag_name: 'cli-v4.9.0' },
      { tag_name: 'cli-v4.10.0' },
      { tag_name: 'v9.0.0' },
      { tag_name: 'cli-v5.0.0', draft: true },
      { tag_name: 'cli-v5.0.0', prerelease: true },
      { tag_name: 'cli-v4.2.1' },
    ];
    expect(newestCliRelease(releases)).toBe('4.10.0');
    expect(() => newestCliRelease([{ tag_name: 'v1.0.0' }])).toThrow('no cli-v release');
    expect(() => newestCliRelease({ message: 'rate limited' })).toThrow('no list of releases');
  });

  it('reads the version the public metadata carries', () => {
    expect(installedWorkerVersion(metadata({ report_worker_version: '4.2.0' }))).toBe('4.2.0');
    expect(installedWorkerVersion(metadata({ report_worker_version: 'unknown' }))).toBeNull();
    expect(installedWorkerVersion(metadata({}))).toBeNull();
    expect(() => installedWorkerVersion('<html>')).toThrow('no resource metadata');
  });

  it('fails for a worker older than the newest release, or with no version', () => {
    expect(reportWorkerVerdict('4.2.0', '4.2.0').ok).toBe(true);
    expect(reportWorkerVerdict('4.3.0-dev', '4.2.0').ok).toBe(true);
    for (const installed of ['4.1.9', '4.1.0+local', '3.9.0', null]) {
      const { ok, message } = reportWorkerVerdict(installed, '4.2.0');
      expect(ok).toBe(false);
      expect(message).toContain('install-report-worker -- 4.2.0 --prod');
    }
  });
});
