import { v } from 'convex/values';

export type Sport80Federation = 'USAW' | 'BWL';

export type Sport80Site = {
  federation: Sport80Federation;
  origin: string;
  idPrefix: string;
  resultsJob: string;
};

export const SPORT80_SITES: Readonly<Record<Sport80Federation, Sport80Site>> = {
  USAW: { federation: 'USAW', origin: 'https://usaweightlifting.sport80.com', idPrefix: '', resultsJob: 'results-sport80' },
  BWL: { federation: 'BWL', origin: 'https://bwl.sport80.com', idPrefix: 'bwl-', resultsJob: 'results-bwl-sport80' },
};

export const sport80FederationArg = v.union(v.literal('USAW'), v.literal('BWL'));

export const SPORT80_FEDERATIONS: readonly Sport80Federation[] = ['USAW', 'BWL'];

export const isSport80Federation = (value: string): value is Sport80Federation => SPORT80_FEDERATIONS.some((federation) => federation === value);

export function sport80FederationOf(federation: string | null | undefined): Sport80Federation | null {
  if (federation === undefined || federation === null) return 'USAW';
  return isSport80Federation(federation) ? federation : null;
}

export const siteIdOf = (federation: Sport80Federation, sourceId: string): string => `${SPORT80_SITES[federation].idPrefix}${sourceId}`;

const PREFIXED_SITES = SPORT80_FEDERATIONS.map((federation) => SPORT80_SITES[federation]).filter((site) => site.idPrefix !== '');

export function federationOfSiteId(id: string): Sport80Federation {
  return PREFIXED_SITES.find((site) => id.startsWith(site.idPrefix))?.federation ?? 'USAW';
}

export function sourceIdOf(id: string): string {
  return id.slice(SPORT80_SITES[federationOfSiteId(id)].idPrefix.length);
}
