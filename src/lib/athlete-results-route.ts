import { type CountedRow, countedHistory, hasNamesakes, soleLifter } from '../../convex/lib/lifterKeys';
import type { AthleteRequest } from '@/lib/api/results-api';
import type { Href } from 'expo-router';

export type AthleteResultsParams = {
  name?: string | string[];
  lifter?: string | string[];
  membership?: string | string[];
  other?: string | string[];
};

const OTHER_RESULTS = '1';

function firstValue(value: string | string[] | undefined): string | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  return first === undefined || first.trim() === '' ? undefined : first;
}

export function athleteResultsHref(request: AthleteRequest): Href {
  const params: Record<string, string> = { name: request.name };
  if (request.lifter) params.lifter = request.lifter;
  if (request.membership) params.membership = request.membership;
  if (request.other) params.other = OTHER_RESULTS;
  return { pathname: '/shared-screens/athlete-results', params };
}

export function athleteRequestOf(params: AthleteResultsParams): AthleteRequest | null {
  const name = firstValue(params.name);
  if (name === undefined) return null;
  return {
    name,
    lifter: firstValue(params.lifter),
    membership: firstValue(params.membership),
    other: firstValue(params.other) === OTHER_RESULTS,
  };
}

export function athleteRequestKey(request: AthleteRequest): string {
  return JSON.stringify([request.name, request.lifter ?? '', request.membership ?? '', request.other === true]);
}

type SelectableRow = CountedRow & { matched_memberships?: string[]; other_memberships?: string[] };

export const rowsOfMembership = <Row extends SelectableRow>(rows: readonly Row[], membership: string): Row[] =>
  rows.filter((row) => row.matched_memberships?.includes(membership));

const namesALifter = (rows: readonly SelectableRow[], membership: string): boolean =>
  rows.some((row) => row.matched_memberships?.includes(membership) || row.other_memberships?.includes(membership));

const haveSeveralOwners = (rows: readonly SelectableRow[]): boolean =>
  hasNamesakes(rows) || new Set(rows.map((row) => row.matched_memberships?.join()).filter(Boolean)).size > 1;

export function rowsForRequest<Row extends SelectableRow>(rows: Row[], request: AthleteRequest): Row[] {
  if (request.lifter) return rows.filter((row) => row.lifter_id === request.lifter);
  if (request.other) return rows.filter((row) => row.lifter_id === undefined);
  const { membership } = request;
  const own = membership && namesALifter(rows, membership) ? rowsOfMembership(rows, membership) : rows;
  return haveSeveralOwners(own) ? [] : own;
}

export function countedRowsOfMember<Row extends SelectableRow>(rows: Row[], name: string, memberId: string | undefined): Row[] {
  if (memberId === undefined || !namesALifter(rows, memberId)) return hasNamesakes(rows) ? [] : rows;
  const own = rowsForRequest(rows, { name, membership: memberId });
  const lifter = soleLifter(own);
  return lifter === null ? own : countedHistory(rows, lifter);
}
