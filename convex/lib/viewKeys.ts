import { groupOf } from './json';
import { foldedFilter } from './referenceFilters';
import type { SourceTable } from './views';

export const escapeKeyPart = (part: string) => part.replace(/%/g, '%25').replace(/\|/g, '%7C');
export const unescapeKeyPart = (escaped: string) => escaped.replace(/%7C|%25/g, (code) => (code === '%7C' ? '|' : '%'));

export const natKey = (federation: string, ageCategory: string) =>
  `nat|${escapeKeyPart(federation)}|${escapeKeyPart(ageCategory)}`;

export type MeetViewPart =
  | 'package_static'
  | 'schedule'
  | 'sessions'
  | 'athletes'
  | 'timelines'
  | 'stats'
  | 'keys'
  | 'results';
export const MEET_VIEW_PARTS: readonly MeetViewPart[] = [
  'package_static',
  'schedule',
  'sessions',
  'athletes',
  'timelines',
  'stats',
  'keys',
  'results',
];
export const meetViewsPrefix = (meet: string) => `meet|${escapeKeyPart(meet)}|`;
export const meetKey = (meet: string, part: MeetViewPart) => `${meetViewsPrefix(meet)}${part}`;
export const meetSessionKey = (meet: string, sessionNumber: number) => `${meetSessionPrefix(meet)}${sessionNumber}`;
export const meetSessionPrefix = (meet: string) => `${meetViewsPrefix(meet)}session|`;

export const REF_VIEWS = {
  records: 'ref|records',
  standards: 'ref|standards',
  qualifying_totals: 'ref|qualifying_totals',
  intl_rankings: 'ref|intl_rankings',
  clubs: 'ref|clubs',
  club_spellings: 'ref|club_spellings',
  wso_list: 'ref|wso_list',
  record_categories: 'ref|record_categories',
  qualifying_total_categories: 'ref|qualifying_total_categories',
} as const;

export const RECORDS_OF_FEDERATION_PREFIX = 'records|';
export const QUALIFYING_TOTALS_OF_EVENT_PREFIX = 'qualifying_totals|';
export const recordsOfFederationKey = (federation: string) => `${RECORDS_OF_FEDERATION_PREFIX}${escapeKeyPart(foldedFilter(federation))}`;
export const qualifyingTotalsOfEventKey = (event: string) => `${QUALIFYING_TOTALS_OF_EVENT_PREFIX}${escapeKeyPart(foldedFilter(event))}`;

export const wsoKey = (wso: string) => `wso|${escapeKeyPart(wso)}`;
export const adaptiveKey = (gender: string, excludeFederation: string, season: string) =>
  `adaptive|${escapeKeyPart(gender.toLowerCase())}|${escapeKeyPart(excludeFederation)}|${escapeKeyPart(season)}`;

export const MEET_INDEX_VIEW = 'index|meets';

export const MEET_NAMES_VIEW = 'index|meet_names';

export const INTERNAL_VIEW_PREFIXES = ['search|', 'index|', 'rebuild|'] as const;

export const RESULT_NAMES_VIEW = 'search|names';
export const SEARCH_SHARD_PREFIX = 'search|bigram|';
export const searchShardKey = (bigram: string) => `${SEARCH_SHARD_PREFIX}${encodeURIComponent(bigram)}`;
export const SEARCH_SHARD_SIZES_VIEW = 'search|bigram-sizes|v2';
export const LEGACY_SEARCH_SHARD_SIZES_VIEWS = ['search|bigram-sizes'] as const;

export const VIEW_SOURCES = {
  nat: ['lifting_results'],
  meetPackage: ['meets', 'athletes', 'session_schedule', 'lifting_results'],
  meetSchedule: ['session_schedule'],
  meetRoster: ['athletes', 'session_schedule'],
  meetAthletes: ['athletes'],
  meetTimelines: ['athletes', 'lifting_results'],
  meetStats: ['meets', 'athletes', 'lifting_results'],
  meetKeys: ['athletes'],
  meetResults: ['lifting_results'],
  records: ['records'],
  standards: ['standards'],
  qualifying_totals: ['qualifying_totals'],
  intl_rankings: ['intl_rankings'],
  clubs: ['athletes'],
  wso: ['wso_records'],
  adaptive: ['lifting_results'],
} as const satisfies Record<string, readonly SourceTable[]>;

export const MEET_PART_SOURCES: Record<MeetViewPart, readonly SourceTable[]> = {
  package_static: VIEW_SOURCES.meetPackage,
  schedule: VIEW_SOURCES.meetSchedule,
  sessions: VIEW_SOURCES.meetRoster,
  athletes: VIEW_SOURCES.meetAthletes,
  timelines: VIEW_SOURCES.meetTimelines,
  stats: VIEW_SOURCES.meetStats,
  keys: VIEW_SOURCES.meetKeys,
  results: VIEW_SOURCES.meetResults,
};

export const ADAPTIVE_VIEW_ARGS = [
  { gender: 'men', excludeFederation: 'BWL' },
  { gender: 'women', excludeFederation: 'BWL' },
] as const;

export type HintId = { kind: string; key: string };

export type ViewDependencies = {
  hints: HintId[];
  roster?: { meet: string; part: 'timelines' | 'stats' };
};

export type ParsedViewKey =
  | { family: 'meet'; meet: string; part: MeetViewPart }
  | { family: 'session'; meet: string; sessionNumber: number }
  | { family: 'nat'; federation: string; ageCategory: string }
  | { family: 'adaptive'; gender: string; excludeFederation: string; season: string }
  | { family: 'wso'; wso: string }
  | { family: 'recordsOfFederation'; federation: string }
  | { family: 'qualifyingTotalsOfEvent'; event: string };

const MEET_PART_PATTERN = new RegExp(`^meet\\|([^|]*)\\|(${MEET_VIEW_PARTS.join('|')})$`);
const MEET_SESSION_PATTERN = /^meet\|([^|]*)\|session\|(\d+)$/;
const NAT_PATTERN = /^nat\|([^|]*)\|([^|]*)$/;
const ADAPTIVE_PATTERN = /^adaptive\|([^|]*)\|([^|]*)\|([^|]*)$/;
const WSO_PATTERN = /^wso\|([^|]*)$/;
const RECORDS_OF_FEDERATION_PATTERN = /^records\|([^|]*)$/;
const QUALIFYING_TOTALS_OF_EVENT_PATTERN = /^qualifying_totals\|([^|]*)$/;

export function parseViewKey(key: string): ParsedViewKey | null {
  const session = MEET_SESSION_PATTERN.exec(key);
  if (session) return { family: 'session', meet: unescapeKeyPart(groupOf(session, 1)), sessionNumber: Number(session[2]) };
  const meetPart = MEET_PART_PATTERN.exec(key);
  const part = meetPart === null ? undefined : MEET_VIEW_PARTS.find((known) => known === meetPart[2]);
  if (meetPart && part !== undefined) return { family: 'meet', meet: unescapeKeyPart(groupOf(meetPart, 1)), part };
  const nat = NAT_PATTERN.exec(key);
  if (nat) return { family: 'nat', federation: unescapeKeyPart(groupOf(nat, 1)), ageCategory: unescapeKeyPart(groupOf(nat, 2)) };
  const adaptive = ADAPTIVE_PATTERN.exec(key);
  if (adaptive) {
    const [gender = '', excludeFederation = '', season = ''] = adaptive.slice(1).map(unescapeKeyPart);
    return { family: 'adaptive', gender, excludeFederation, season };
  }
  const wso = WSO_PATTERN.exec(key);
  if (wso) return { family: 'wso', wso: unescapeKeyPart(groupOf(wso, 1)) };
  const records = RECORDS_OF_FEDERATION_PATTERN.exec(key);
  if (records) return { family: 'recordsOfFederation', federation: unescapeKeyPart(groupOf(records, 1)) };
  const totals = QUALIFYING_TOTALS_OF_EVENT_PATTERN.exec(key);
  if (totals) return { family: 'qualifyingTotalsOfEvent', event: unescapeKeyPart(groupOf(totals, 1)) };
  return null;
}

const REF_VIEW_TABLES: Record<string, string> = {
  [REF_VIEWS.records]: 'records',
  [REF_VIEWS.standards]: 'standards',
  [REF_VIEWS.qualifying_totals]: 'qualifying_totals',
  [REF_VIEWS.intl_rankings]: 'intl_rankings',
  [REF_VIEWS.clubs]: 'athletes',
  [REF_VIEWS.club_spellings]: 'athletes',
  [REF_VIEWS.wso_list]: 'wso_records',
  [REF_VIEWS.record_categories]: 'records',
  [REF_VIEWS.qualifying_total_categories]: 'qualifying_totals',
};

export function viewDependencies(key: string): ViewDependencies | null {
  const parsed = parseViewKey(key);
  switch (parsed?.family) {
    case 'session':
      return { hints: [{ kind: 'meet', key: parsed.meet }] };
    case 'meet': {
      const { meet, part } = parsed;
      const hints = [{ kind: 'meet', key: meet }];
      return part === 'timelines' || part === 'stats' ? { hints, roster: { meet, part } } : { hints };
    }
    case 'nat':
      return { hints: [{ kind: 'nat', key: JSON.stringify([parsed.federation, parsed.ageCategory]) }] };
    case 'adaptive':
      return { hints: [{ kind: 'adaptive', key: '1' }] };
    case 'wso':
      return { hints: [{ kind: 'table', key: 'wso_records' }] };
    case 'recordsOfFederation':
      return { hints: [{ kind: 'table', key: 'records' }] };
    case 'qualifyingTotalsOfEvent':
      return { hints: [{ kind: 'table', key: 'qualifying_totals' }] };
    case undefined: {
      const table = REF_VIEW_TABLES[key];
      return table === undefined ? null : { hints: [{ kind: 'table', key: table }] };
    }
  }
}

export function athleteChangeAffects(part: 'timelines' | 'stats', since: string | undefined, meta: string | undefined): boolean {
  if (part === 'timelines') return true;
  return since === undefined || meta === undefined || since < meta;
}

export function earliestSince(a: string | undefined, b: string | undefined): string | undefined {
  if (a === undefined || b === undefined) return undefined;
  return a < b ? a : b;
}
