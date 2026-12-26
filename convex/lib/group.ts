import { apiError, requireDateRange, requireIsoDate } from './validation';

export type Group = { kind: 'club' | 'wso'; name: string };

export function checkGroupDates({ from, to }: { from?: string; to?: string }): void {
  if (from !== undefined && to !== undefined) return requireDateRange({ from, to }, null);
  requireIsoDate('from', from);
  requireIsoDate('to', to);
}

export function askedGroup({ club, wso }: { club?: string; wso?: string }): Group | null {
  if (club !== undefined && wso !== undefined) throw apiError(400, 'ask for a club or a WSO, not both');
  const group: Group | null = club !== undefined ? { kind: 'club', name: club } : wso !== undefined ? { kind: 'wso', name: wso } : null;
  if (group !== null && group.name.trim() === '') throw apiError(400, `${group.kind} must not be blank`);
  return group;
}

export const groupLabel = ({ kind, name }: Group): string => `${kind === 'club' ? 'club' : 'WSO'} "${name}"`;
