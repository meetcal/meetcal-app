import { JOBS } from '../../convex/cronJobs';
import { federationOfRow } from '../../convex/lib/federations';
import { HOME_NATIONS, RECORD_PROVINCES } from '../../convex/lib/wsoSources';
import type { TableNames } from '../../convex/_generated/dataModel';
import type { ActionCtx } from '../../convex/_generated/server';
import { ScriptError } from '../effects/script-error';

export type Federation = 'USAW' | 'USAMW' | 'WCH' | 'BWL' | 'UMWF' | 'IWF';
export const FEDERATIONS: readonly Federation[] = ['USAW', 'USAMW', 'WCH', 'BWL', 'UMWF', 'IWF'];

export type Row = Record<string, unknown>;

export type VerifiedTable = 'meets' | 'athletes' | 'sport80_entrants' | 'standards' | 'qualifying_totals' | 'records' | 'wso_records' | 'intl_rankings' | 'watched_pages';

export type VerifiedJob = {
  label: string;
  federations: readonly Federation[];
  writes: Partial<Record<VerifiedTable, (row: Row) => boolean>>;
  reads?: readonly TableNames[];
};

const everyRow = () => true;
const ofFederation = (federation: Federation) => (row: Row) => federationOfRow(typeof row.federation === 'string' ? row.federation : undefined) === federation;
const ofRecordType = (recordType: Federation) => (row: Row) => row.recordType === recordType;
const PROVINCES: ReadonlySet<unknown> = new Set(Object.values(RECORD_PROVINCES));
const NATIONS: ReadonlySet<unknown> = new Set(HOME_NATIONS);

export const VERIFIED_JOBS: Readonly<Record<string, VerifiedJob>> = {
  'meet-sync': { label: 'USAW Meets', federations: ['USAW'], writes: { meets: ofFederation('USAW') } },
  entries: {
    label: 'USAW Start Lists',
    federations: ['USAW'],
    writes: { athletes: everyRow, sport80_entrants: everyRow },
    reads: ['meets', 'entry_targets', 'sport80_entrant_checks'],
  },
  standards: { label: 'USAW Standards', federations: ['USAW'], writes: { standards: ofFederation('USAW') } },
  records: { label: 'American Records', federations: ['USAW'], writes: { records: ofRecordType('USAW') } },
  'intl-rankings': { label: 'USAW International Rankings', federations: ['USAW'], writes: { intl_rankings: everyRow } },
  'wso-records': { label: 'WSO Records', federations: ['USAW'], writes: { wso_records: (row) => !PROVINCES.has(row.wso) && !NATIONS.has(row.wso) } },
  'usamw-events': { label: 'USAMW Events', federations: ['USAMW'], writes: { meets: ofFederation('USAMW') } },
  'usamw-national-records': { label: 'USAMW Records', federations: ['USAMW'], writes: { records: ofRecordType('USAMW') } },
  'wch-standards': { label: 'Weightlifting Canada Standards', federations: ['WCH'], writes: { standards: ofFederation('WCH') } },
  'wch-qualifying-totals': { label: 'Weightlifting Canada Qualifying Totals', federations: ['WCH'], writes: { qualifying_totals: ofFederation('WCH') } },
  'wch-masters-totals': { label: 'Canadian Masters Qualifying Totals', federations: ['WCH'], writes: { qualifying_totals: ofFederation('WCH') } },
  'wch-records': { label: 'Weightlifting Canada Records', federations: ['WCH'], writes: { records: ofRecordType('WCH') } },
  'wch-province-records': { label: 'Canadian Provincial Records', federations: ['WCH'], writes: { wso_records: (row) => PROVINCES.has(row.wso) } },
  'bwl-standards': { label: 'British Standards', federations: ['BWL'], writes: { standards: ofFederation('BWL') } },
  'bwl-qualifying-totals': { label: 'British Qualifying Totals', federations: ['BWL'], writes: { qualifying_totals: ofFederation('BWL') } },
  'bwl-records': { label: 'British Records', federations: ['BWL'], writes: { records: ofRecordType('BWL') } },
  'bwl-masters-records': { label: 'British Masters Records', federations: ['BWL'], writes: { records: ofRecordType('BWL') } },
  'bwl-home-nation-records': { label: 'British Home Nation Records', federations: ['BWL'], writes: { wso_records: (row) => NATIONS.has(row.wso) } },
  'umwf-records': { label: 'UMWF Records', federations: ['UMWF'], writes: { records: ofRecordType('UMWF') } },
  'iwf-world-records': { label: 'IWF World Records', federations: ['IWF'], writes: { records: ofRecordType('IWF') } },
  urlwatch: { label: 'Watched Pages', federations: ['USAW', 'USAMW', 'WCH', 'BWL'], writes: { watched_pages: everyRow } },
};

const NEEDS_EVERY_RESULT = 'compares with the whole results or lifter history, which is too large to copy for a check';
const NOT_A_SCRAPER = 'reads no federation source';

export const UNVERIFIED_JOBS: Readonly<Record<string, string>> = {
  'results-sport80': NEEDS_EVERY_RESULT,
  'results-bwl-sport80': NEEDS_EVERY_RESULT,
  'wch-results-bc': NEEDS_EVERY_RESULT,
  'wch-results': NEEDS_EVERY_RESULT,
  'lifters-sport80': NEEDS_EVERY_RESULT,
  'complete-ended-meets': NOT_A_SCRAPER,
  'views-refresh': NOT_A_SCRAPER,
  'rotate-access-pass': NOT_A_SCRAPER,
  'meet-submissions-cleanup': NOT_A_SCRAPER,
  'schedule-publications-expire': NOT_A_SCRAPER,
  'result-date-health': NOT_A_SCRAPER,
  'unresolved-results': NOT_A_SCRAPER,
};

export type ActionRunner = ActionCtx['runAction'];

export function cronRunOf(job: string, only: readonly string[] | null): (runAction: ActionRunner) => Promise<unknown> {
  const run = JOBS[job]?.run;
  if (run === undefined || run.kind === 'mutation') throw new ScriptError({ message: `${job} is not a scraper cron job` });
  if (run.kind === 'action') {
    if (only !== null) throw new ScriptError({ message: `${job} reads one source, so --only does not apply to it` });
    return (runAction) => runAction(run.fn, {});
  }
  return (runAction) => run.runLink({ runAction }, only);
}

export type JobFilter = { federations: readonly Federation[]; jobs: readonly string[] };

export function selectedJobs({ federations, jobs }: JobFilter): string[] {
  const unknown = jobs.filter((job) => !(job in VERIFIED_JOBS));
  if (unknown.length) {
    const reasons = unknown.map((job) => (UNVERIFIED_JOBS[job] ? `${job} (${UNVERIFIED_JOBS[job]})` : job));
    throw new ScriptError({ message: `cannot verify ${reasons.join(', ')}. Jobs: ${Object.keys(VERIFIED_JOBS).join(', ')}` });
  }
  const selected = Object.entries(VERIFIED_JOBS)
    .filter(([job, { federations: of }]) => (jobs.length === 0 || jobs.includes(job)) && (federations.length === 0 || of.some((federation) => federations.includes(federation))))
    .map(([job]) => job);
  if (selected.length === 0) throw new ScriptError({ message: `${jobs.join(', ')} reads no source of ${federations.join(', ')}` });
  return selected;
}
