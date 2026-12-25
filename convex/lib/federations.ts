import { v } from 'convex/values';
import { normalizeFederation } from './normalize';
import { apiError } from './validation';

export const DEFAULT_FEDERATION = 'USAW';

export const HIDDEN_FEDERATIONS: readonly string[] = ['BWL', 'WCH'];

export const MAX_INCLUDED_FEDERATIONS = 8;

export const includeFederationsArg = v.optional(v.array(v.string()));

export const federationOfRow = (federation: string | null | undefined): string => normalizeFederation(federation ?? DEFAULT_FEDERATION);

export function federationToStore(federation: string | null | undefined): string | undefined {
  const of = federationOfRow(federation);
  return of === DEFAULT_FEDERATION ? undefined : of;
}

type GuardedTable = 'records' | 'qualifyingTotals';

const CHECKED_BY_HAND_BEFORE_THEY_SHRINK: Partial<Record<string, { nation: string } & Record<GuardedTable, boolean>>> = {
  BWL: { nation: 'British', records: true, qualifyingTotals: true },
  WCH: { nation: 'Canadian', records: false, qualifyingTotals: true },
};

export function neverShrinks(table: GuardedTable, federation: string): string | undefined {
  const guard = CHECKED_BY_HAND_BEFORE_THEY_SHRINK[federation];
  return guard?.[table] ? guard.nation : undefined;
}

export type FederationFilter = (federation: string | null | undefined) => boolean;

export function federationFilter(include: readonly string[] = []): FederationFilter {
  if (include.length > MAX_INCLUDED_FEDERATIONS) throw apiError(400, `at most ${MAX_INCLUDED_FEDERATIONS} federations to include, got ${include.length}`);
  const included = new Set(include.map(normalizeFederation));
  return (federation) => {
    const of = federationOfRow(federation);
    return !HIDDEN_FEDERATIONS.includes(of) || included.has(of);
  };
}

export const isShownByDefault: FederationFilter = federationFilter();

export const everyFederation: FederationFilter = () => true;

export function hiddenFederationsExcept(include: readonly string[] | undefined): string[] {
  const included = new Set((include ?? []).map(normalizeFederation));
  return HIDDEN_FEDERATIONS.filter((federation) => !included.has(federation));
}

export const includesAllHidden = (include: readonly string[] | undefined): boolean => hiddenFederationsExcept(include).length === 0;

export const includesAnyHidden = (include: readonly string[] | undefined): boolean => hiddenFederationsExcept(include).length < HIDDEN_FEDERATIONS.length;

export function filterFor(include: readonly string[] | undefined): FederationFilter {
  const filter = federationFilter(include);
  if (!includesAnyHidden(include)) return isShownByDefault;
  return includesAllHidden(include) ? everyFederation : filter;
}
