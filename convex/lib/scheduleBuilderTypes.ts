import { normalizeName } from './names';

export type BuilderEntrant = {
  memberId: string;
  name: string;
  age: number;
  club: string;
  gender: string;
  weightClass: string;
  entryTotal: number;
  rosterId?: string;
};

export type AgePool = 'youth' | 'open' | 'masters' | '';

export type BuiltAthlete = BuilderEntrant & { key: string; withdrawn?: true; seat?: { session: number; platform: string } };

export type RowTimes = { date: string; startTime: string; weighInTime: string };

export type PublishedPart = RowTimes & { weightClass: string; platform?: string };

export type BuiltGroup = {
  platform: string;
  gender: string;
  ageGroup: AgePool;
  split: string;
  weightClasses: string[];
  athletes: BuiltAthlete[];
  times?: RowTimes;
  publishedRows?: PublishedPart[];
  storedPlatform?: string;
  locked?: boolean;
};

export type BuiltSession = {
  id: number;
  number: number;
  date: string;
  startTime: string;
  weighInTime: string;
  groups: BuiltGroup[];
  locked?: boolean;
  lockedPlatforms?: string[];
};

export type BuilderWarningCode = 'noEntrants' | 'unscheduled' | 'overCapacity' | 'mixedGroup' | 'overlap' | 'skippedEdit' | 'lockedEdit' | 'lockedWithdrawn' | 'noPublishedTimes';

export type BuilderWarning = { code: BuilderWarningCode; message: string };

export type BuiltSchedule = { athletes: number; sessions: BuiltSession[]; warnings: BuilderWarning[] };

export function athleteKeyOf(memberId: string, foldedName: string): string {
  return `${memberId}|${foldedName}`;
}

export function athleteKey(entrant: Pick<BuilderEntrant, 'memberId' | 'name'>): string {
  return athleteKeyOf(entrant.memberId, normalizeName(entrant.name));
}


export type RosterAthlete = BuilderEntrant & { _id: string; sessionNumber?: number; sessionPlatform?: string; adaptive: boolean };

export type PublishedRow = RowTimes & { sessionId: number; platform: string; weightClass: string };

export type Sport80Entrant = BuilderEntrant & { wso?: string };

export type PublishedBase = { rows: readonly PublishedRow[]; roster: readonly RosterAthlete[]; sport80: readonly Sport80Entrant[] | null };

export type LockedPlace = { session: number; platform: string };

export type PublishedBuild = BuiltSchedule & { unplaced: BuiltAthlete[]; removed: BuiltAthlete[]; locked: LockedPlace[] };
