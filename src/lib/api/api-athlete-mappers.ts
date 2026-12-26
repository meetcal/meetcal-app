import { bestWeights } from '@/lib/year-bests';
import { isRecord } from '@/lib/is-record';
import { isLiftResult } from '@/lib/athletes';
import { LiftResult, AthleteMeetResult, type AthleteLookup, type LifterCard, type LifterChoice, type PRIndexes } from '@/data/types/athletes';
import { formatApiTime, normalizePlatform, type ApiScheduleRow } from '@/lib/api/api-meet-mappers';
import { assertArray, assertHasFields, assertObject, nullableNumber, nullableString, toFiniteNumber } from '@/lib/api/api-validators';

export type ApiAthlete = {
  member_id?: string | null;
  adaptive?: boolean | null;
  age?: number | string | null;
  club?: string | null;
  entry_total?: number | string | null;
  gender?: string | null;
  meet?: string;
  name: string;
  session_number?: number | null;
  session_platform?: string | null;
  weight_class?: string | null;
  wso?: string | null;
};

export type ApiAthleteWithSession = ApiAthlete & {
  date?: string | null;
  start_time?: string | null;
  weigh_in_time?: string | null;
  schedule_row?: ApiScheduleRow | null;
  session?: {
    session_number: number;
    session_platform: string;
    date?: string | null;
    start_time?: string | null;
    weigh_in_time?: string | null;
  } | null;
};

export type ApiLiftingResult = {
  id?: number | null;
  event_id?: string | null;
  federation?: string | null;
  meet: string;
  date: string;
  name: string;
  age?: string | number | null;
  body_weight?: number | null;
  snatch1?: number | null;
  snatch2?: number | null;
  snatch3?: number | null;
  snatch_best?: number | null;
  cj1?: number | null;
  cj2?: number | null;
  cj3?: number | null;
  cj_best?: number | null;
  total?: number | null;
  adaptive?: boolean | null;
};

export type ApiYearBests = {
  best_snatch: number;
  best_cj: number;
  best_total: number;
};

export function readApiAthlete(row: unknown): LiftResult {
  assertObject(row, 'athlete');
  const session = isRecord(row.session) ? row.session : {};
  const scheduleRow = isRecord(row.schedule_row) ? row.schedule_row : {};
  const firstText = (...values: unknown[]) => values.map(nullableString).find((value) => value !== null) ?? undefined;
  const sessionNumber = nullableNumber(row.session_number) ?? nullableNumber(session.session_number);
  const sessionPlatform = firstText(row.session_platform, session.session_platform);
  const date = firstText(row.date, scheduleRow.date, session.date);
  const startTime = firstText(row.start_time, scheduleRow.start_time, session.start_time);
  const weighInTime = firstText(row.weigh_in_time, scheduleRow.weigh_in_time, session.weigh_in_time);

  const athlete = {
    memberId: nullableString(row.member_id) || '',
    name: nullableString(row.name) ?? '',
    age: toFiniteNumber(row.age, 0),
    club: nullableString(row.club) ?? '',
    wso: nullableString(row.wso) || undefined,
    gender: nullableString(row.gender) || '',
    weightClass: nullableString(row.weight_class) || '',
    entryTotal: toFiniteNumber(row.entry_total, 0),
    adaptive: row.adaptive === true,
    session: sessionNumber !== null && sessionPlatform
      ? {
          number: sessionNumber,
          platform: normalizePlatform(sessionPlatform),
          ...(date !== undefined && { date }),
          ...(startTime !== undefined && { startTime: formatApiTime(startTime) }),
          ...(weighInTime !== undefined && { weighInTime: formatApiTime(weighInTime) }),
        }
      : undefined,
  };
  if (!isLiftResult(athlete)) throw new Error('athlete contains invalid fields');
  return athlete;
}

export function readApiAthletes(rows: readonly unknown[], source: string): LiftResult[] {
  const athletes: LiftResult[] = [];
  let dropped = 0;
  for (const row of rows) {
    try {
      athletes.push(readApiAthlete(row));
    } catch {
      dropped += 1;
    }
  }
  if (dropped > 0) {
    console.warn(`[api] ${source}: dropped ${dropped} of ${rows.length} malformed athlete rows`);
  }
  return athletes;
}

function fallbackEventId(meet: string, date: string, name: string): string {
  return `${meet}|${date}|${name}`;
}

export function readApiLiftingResult(row: unknown): AthleteMeetResult {
  assertObject(row, 'lifting result');
  const meet = nullableString(row.meet) ?? '';
  const date = nullableString(row.date) ?? '';
  const name = nullableString(row.name) ?? '';
  return {
    event_id: nullableString(row.event_id) || fallbackEventId(meet, date, name),
    meet,
    date,
    name,
    age: nullableString(row.age) ?? nullableNumber(row.age) ?? '',
    body_weight: nullableNumber(row.body_weight) ?? 0,
    snatch1: nullableNumber(row.snatch1),
    snatch2: nullableNumber(row.snatch2),
    snatch3: nullableNumber(row.snatch3),
    snatch_best: nullableNumber(row.snatch_best),
    cj1: nullableNumber(row.cj1),
    cj2: nullableNumber(row.cj2),
    cj3: nullableNumber(row.cj3),
    cj_best: nullableNumber(row.cj_best),
    total: nullableNumber(row.total),
    ...(typeof row.sole_lifter_id === 'string' && row.sole_lifter_id !== '' ? { sole_lifter_id: row.sole_lifter_id } : {}),
    ...(row.matched_to_name === true ? { matched_to_name: true } : {}),
    ...(typeof row.lifter_id === 'string' && row.lifter_id !== '' ? { lifter_id: row.lifter_id } : {}),
  };
}

export const NO_PR = -1;

function requiredString(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new Error(`${label} expected a string`);
  return value;
}

function readLifterCard(value: unknown, label: string): LifterCard {
  const card = assertHasFields(value, label, ['id', 'name', 'label']);
  return { id: requiredString(card.id, `${label}.id`), name: requiredString(card.name, `${label}.name`), label: requiredString(card.label, `${label}.label`) };
}

function readLifterChoice(value: unknown, label: string): LifterChoice {
  const choice = assertHasFields(value, label, ['results', 'latest_date']);
  return { ...readLifterCard(choice, label), results: toFiniteNumber(choice.results), latestDate: nullableString(choice.latest_date) ?? '' };
}

function prIndex(value: unknown, rowCount: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < rowCount ? value : NO_PR;
}

function readCurrentBests(prs: unknown, rowCount: number, label: string): PRIndexes {
  const current = assertHasFields(assertHasFields(prs, label, ['current']).current, `${label}.current`, ['snatch', 'cj', 'total']);
  return { snatch: prIndex(current.snatch, rowCount), cj: prIndex(current.cj, rowCount), total: prIndex(current.total, rowCount) };
}

function readYearBests(value: unknown, label: string) {
  const fields = assertHasFields(value, label, ['best_snatch', 'best_cj', 'best_total']);
  const weight = (key: string) => {
    const kg = nullableNumber(fields[key]);
    if (kg === null || kg < 0) throw new Error(`${label}.${key} expected a nonnegative weight`);
    return kg;
  };
  return bestWeights(weight('best_snatch'), weight('best_cj'), weight('best_total'));
}

export function readAthleteLookup(value: unknown, label: string, decodeRows: (json: unknown) => unknown): AthleteLookup {
  const answer = assertHasFields(value, label, ['kind']);
  if (answer.kind === 'choose') {
    const choice = assertHasFields(answer, label, ['name', 'lifters', 'other_results']);
    return {
      kind: 'choose',
      name: requiredString(choice.name, `${label}.name`),
      lifters: assertArray(choice.lifters, `${label}.lifters`).map((row, index) => readLifterChoice(row, `${label}.lifters[${index}]`)),
      otherResults: toFiniteNumber(choice.other_results),
    };
  }
  if (answer.kind !== 'results') throw new Error(`${label} answered an unknown kind`);
  const results = assertHasFields(answer, label, ['lifter', 'json', 'prs']);
  const rows = assertArray(decodeRows(results.json), `${label}.json`).map(readApiLiftingResult);
  return {
    kind: 'results',
    lifter: results.lifter === null ? null : readLifterCard(results.lifter, `${label}.lifter`),
    rows,
    prs: readCurrentBests(results.prs, rows.length, `${label}.prs`),
    ...(results.year_bests == null ? {} : { yearBests: readYearBests(results.year_bests, `${label}.year_bests`) }),
  };
}

export function mapApiYearBests(row: ApiYearBests) {
  return {
    bestSnatch: toFiniteNumber(row.best_snatch),
    bestCJ: toFiniteNumber(row.best_cj),
    bestTotal: toFiniteNumber(row.best_total),
  };
}

const BESTS_FIELDS = ['best_snatch', 'best_cj', 'best_total'];

const readBestWeights = (fields: Record<string, unknown>): ApiYearBests => ({
  best_snatch: toFiniteNumber(fields.best_snatch),
  best_cj: toFiniteNumber(fields.best_cj),
  best_total: toFiniteNumber(fields.best_total),
});

function readEntrantBests(value: unknown, label: string): { memberId: string; bests: ApiYearBests } {
  const fields = assertHasFields(value, label, ['member_id', ...BESTS_FIELDS]);
  if (typeof fields.member_id !== 'string') throw new Error(`${label} has invalid member_id`);
  return { memberId: fields.member_id, bests: readBestWeights(fields) };
}

export function parseNamedBests(rows: unknown[], label: string) {
  return rows.map((row, index) => {
    const at = `${label}[${index}]`;
    const fields = assertHasFields(row, at, ['name', ...BESTS_FIELDS]);
    if (typeof fields.name !== 'string') throw new Error(`${at} has invalid name`);
    const entrants = fields.entrants === undefined ? [] : assertArray(fields.entrants, `${at}.entrants`);
    return {
      name: fields.name,
      bests: readBestWeights(fields),
      entrants: entrants.map((entrant, position) => readEntrantBests(entrant, `${at}.entrants[${position}]`)),
    };
  });
}
