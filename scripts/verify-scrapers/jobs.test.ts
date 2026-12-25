import { JOBS } from '../../convex/cronJobs';
import { cronRunOf, FEDERATIONS, selectedJobs, UNVERIFIED_JOBS, VERIFIED_JOBS } from './jobs';

it('lists every cron job as verified or with the reason it is not', () => {
  const listed = [...Object.keys(VERIFIED_JOBS), ...Object.keys(UNVERIFIED_JOBS)];
  expect(listed.sort()).toEqual(Object.keys(JOBS).sort());
});

it('selects the jobs of a federation, a name, or all of them', () => {
  expect(selectedJobs({ federations: ['UMWF'], jobs: [] })).toEqual(['umwf-records']);
  expect(selectedJobs({ federations: ['USAMW'], jobs: [] })).toEqual(['usamw-events', 'usamw-national-records', 'urlwatch']);
  expect(selectedJobs({ federations: [], jobs: ['standards'] })).toEqual(['standards']);
  expect(selectedJobs({ federations: [], jobs: [] })).toEqual(Object.keys(VERIFIED_JOBS));
});

it('has a job for every federation it names', () => {
  for (const federation of FEDERATIONS) expect(selectedJobs({ federations: [federation], jobs: [] })).not.toEqual([]);
});

it('refuses a job and a federation that do not go together', () => {
  expect(() => selectedJobs({ federations: ['WCH'], jobs: ['standards'] })).toThrow('standards reads no source of WCH');
});

it('says why a job cannot be verified', () => {
  expect(() => selectedJobs({ federations: [], jobs: ['results-sport80', 'nonsense'] })).toThrow(/results-sport80 \(compares with the whole results.*nonsense/);
});

it('refuses to run a mutation cron job, or one source of a job with a single source', () => {
  expect(() => cronRunOf('complete-ended-meets', null)).toThrow('is not a scraper');
  expect(() => cronRunOf('standards', ['Ohio'])).toThrow('--only does not apply');
});
