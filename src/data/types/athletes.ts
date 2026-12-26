export const KNOWN_PLATFORMS = ['Red', 'White', 'Blue', 'Stars', 'Stripes', 'Rogue'] as const;

export type Platform = string;

export const UNKNOWN_PLATFORM: Platform = 'Unknown';

export interface LiftResult {
  memberId: string;
  name: string;
  age: number;
  club: string;
  wso?: string;
  gender: string;
  weightClass: string;
  entryTotal: number;
  adaptive: boolean;
  session?: {
    number: number;
    platform: Platform;
    date?: string;
    startTime?: string;
    weighInTime?: string;
    displayDate?: string;
  };
}

export interface AthleteMeetResult {
  event_id: string;
  meet: string;
  date: string;
  name: string;
  age: string | number;
  body_weight: number;
  snatch1: number | null;
  snatch2: number | null;
  snatch3: number | null;
  snatch_best: number | null;
  cj1: number | null;
  cj2: number | null;
  cj3: number | null;
  cj_best: number | null;
  total: number | null;
  lifter_id?: string;
  sole_lifter_id?: string;
  matched_to_name?: true;
  matched_memberships?: string[];
  other_memberships?: string[];
}

export type LifterCard = { id: string; name: string; label: string };

export type LifterChoice = LifterCard & { results: number; latestDate: string };

export type PRIndexes = { snatch: number; cj: number; total: number };

export type AthleteLookup =
  | { kind: 'results'; lifter: LifterCard | null; rows: AthleteMeetResult[]; prs: PRIndexes; yearBests?: AthleteBests }
  | { kind: 'choose'; name: string; lifters: LifterChoice[]; otherResults: number };

export interface AthleteBests {
  snatch_best: number | null;
  cj_best: number | null;
  total: number | null;
}
