import { completeRecord, isRecord, itemAt } from './json';
import { MAX_LEADERBOARD_YEARS, parseDivision, plausible, qpoints, type RankedFields, sinclair } from './leaderboard';
import type { Gender } from './gender';
import { YEAR_NAMED } from './dates';
import { genderOfWord } from './gender';
import { countedLifterOf } from './lifterKeys';
import { entriesOfLifter } from './lifterEntries';
import { memberIdNamesLifter } from './memberIds';
import { normalizeName } from './names';
import { normalizeGender } from './normalize';
import { compareBytes } from './sort';
import { classLimit } from './weightClass';
import { apiError, requireDateRange, requireNonEmpty } from './validation';


export type EliteGroup = 'youth' | 'junior' | 'senior' | 'masters';
export type EliteList = 'overall' | EliteGroup;
export type EliteMethod = 'percentA' | 'qpoints' | 'qmasters' | 'sinclair';
export type EliteMethods = Record<EliteList, EliteMethod>;

export const ELITE_LISTS: readonly EliteList[] = ['overall', 'youth', 'junior', 'senior', 'masters'];

export const ELITE_METHOD_CHOICES: Readonly<Record<EliteList, readonly EliteMethod[]>> = {
  overall: ['percentA', 'sinclair', 'qpoints'],
  youth: ['percentA', 'sinclair'],
  junior: ['percentA', 'qpoints', 'sinclair'],
  senior: ['percentA', 'qpoints', 'sinclair'],
  masters: ['qmasters', 'percentA', 'sinclair'],
};

export const ELITE_LIST_SIZE = 20;

export const YOUTH_MAX_AGE = 17;
export const JUNIOR_MAX_AGE = 20;
export const MASTERS_MIN_AGE = 35;
export const PLAUSIBLE_AGE = { min: 5, max: 100 } as const;

export function groupOfAge(age: number): EliteGroup | null {
  if (!Number.isInteger(age) || age < PLAUSIBLE_AGE.min || age > PLAUSIBLE_AGE.max) return null;
  if (age <= YOUTH_MAX_AGE) return 'youth';
  if (age <= JUNIOR_MAX_AGE) return 'junior';
  if (age < MASTERS_MIN_AGE) return 'senior';
  return 'masters';
}

export const AGE_FACTORS_FIRST_AGE = 30;
export const AGE_FACTORS_WOMEN = [
  1.0, 1.01, 1.021, 1.031, 1.042, 1.052, 1.063, 1.073, 1.084, 1.096, 1.108, 1.122, 1.138, 1.155, 1.173, 1.194, 1.216, 1.24, 1.265, 1.292, 1.321, 1.352,
  1.384, 1.419, 1.456, 1.494, 1.534, 1.575, 1.617, 1.66, 1.704, 1.748, 1.794, 1.841, 1.89, 1.942, 1.996, 2.052, 2.109, 2.168, 2.226, 2.285, 2.343, 2.402,
  2.464, 2.528, 2.597, 2.67, 2.749, 2.831, 2.918, 3.009, 3.104, 3.201, 3.301, 3.403, 3.507, 3.613, 3.72, 3.827, 3.935,
] as const;
export const AGE_FACTORS_MEN = [
  1.0, 1.01, 1.018, 1.026, 1.038, 1.052, 1.064, 1.076, 1.088, 1.1, 1.112, 1.124, 1.136, 1.148, 1.16, 1.173, 1.187, 1.201, 1.215, 1.23, 1.247, 1.264,
  1.283, 1.304, 1.327, 1.351, 1.376, 1.401, 1.425, 1.451, 1.477, 1.504, 1.531, 1.56, 1.589, 1.62, 1.654, 1.693, 1.736, 1.784, 1.833, 1.883, 1.932, 1.981,
  2.031, 2.083, 2.139, 2.202, 2.271, 2.348, 2.43, 2.524, 2.635, 2.755, 2.877, 3.008, 3.168, 3.356, 3.545, 3.709, 3.88, 4.059, 4.247, 4.443, 4.648, 4.863,
] as const;

export function ageFactor(age: number, gender: Gender): number {
  const factors = gender === 'Men' ? AGE_FACTORS_MEN : AGE_FACTORS_WOMEN;
  if (age < AGE_FACTORS_FIRST_AGE) return 1;
  return itemAt(factors, Math.min(age - AGE_FACTORS_FIRST_AGE, factors.length - 1));
}

export function qmasters(total: number, bodyWeight: number, gender: Gender, age: number): number | null {
  const points = qpoints(total, bodyWeight, gender);
  return points === null ? null : points * ageFactor(age, gender);
}

export type EliteStandard = { ageCategory: string; gender: string; weightClass: string; standardA: number };

const STANDARD_CATEGORY: Record<EliteGroup, string> = { youth: 'Youth', junior: 'Junior', senior: 'Senior', masters: 'Senior' };

type ClassTable = { limit: number; open: boolean; weightClass: string; standardA: number }[];

export function standardTables(standards: readonly EliteStandard[]): Map<string, ClassTable> {
  const tables = new Map<string, ClassTable>();
  for (const standard of standards) {
    const parsed = classLimit(standard.weightClass);
    if (!parsed || !(standard.standardA > 0)) continue;
    const key = `${standard.ageCategory}|${normalizeGender(standard.gender)}`;
    const table = tables.get(key) ?? [];
    table.push({ ...parsed, weightClass: standard.weightClass, standardA: standard.standardA });
    tables.set(key, table);
  }
  for (const table of tables.values()) table.sort((a, b) => Number(a.open) - Number(b.open) || a.limit - b.limit);
  return tables;
}

export function standardFor(tables: ReadonlyMap<string, ClassTable>, group: EliteGroup, gender: Gender, bodyWeight: number) {
  const table = tables.get(`${STANDARD_CATEGORY[group]}|${gender}`);
  if (!table || !(bodyWeight > 0)) return null;
  const closed = table.find((row) => !row.open && bodyWeight <= row.limit);
  const chosen = closed ?? table.find((row) => row.open && bodyWeight > row.limit) ?? null;
  return chosen && { weightClass: chosen.weightClass, standardA: chosen.standardA };
}

export type EliteRegistration = { name: string; wso: string; gender: string; age: number; meet: string; meetDate: string; created: number };

export type EliteMember = { name: string; wso: string; gender: Gender | null; birthYear: number | null };

export const isEliteMember = (value: unknown): value is EliteMember => isRecord(value) && typeof value.name === 'string' && typeof value.wso === 'string';

export const registrationGender = (value: string): Gender | null => genderOfWord(value.trim().toLowerCase(), 'registration');

const newer = (next: EliteRegistration, current: EliteRegistration | null) =>
  current === null || next.meetDate > current.meetDate || (next.meetDate === current.meetDate && next.created > current.created);

const meetYear = (registration: EliteRegistration) =>
  registration.meetDate !== '' ? Number(registration.meetDate.slice(0, 4)) : Number(YEAR_NAMED.exec(registration.meet)?.[0] ?? NaN);

export function latestRegistration(registrations: readonly EliteRegistration[]): EliteMember | null {
  let latest: EliteRegistration | null = null;
  let named: EliteRegistration | null = null;
  let aged: EliteRegistration | null = null;
  for (const registration of registrations) {
    if (newer(registration, latest)) latest = registration;
    if (registration.wso.trim() !== '' && newer(registration, named)) named = registration;
    if (Number.isInteger(registration.age) && registration.age > 0 && Number.isInteger(meetYear(registration)) && newer(registration, aged)) {
      aged = registration;
    }
  }
  if (latest === null) return null;
  const birthYear = aged === null ? null : meetYear(aged) - aged.age;
  return { name: latest.name, wso: named?.wso ?? '', gender: registrationGender(latest.gender), birthYear };
}

type NumberHolder = { athleteId: string; nameKeys: readonly string[] };

export function peopleOfNumber(memberId: string, registrations: readonly EliteRegistration[], holder: NumberHolder | null): { lifter: string | null; registrations: EliteRegistration[] }[] {
  const people: { lifter: string | null; names: string[]; registrations: EliteRegistration[] }[] =
    holder === null ? [] : [{ lifter: holder.athleteId, names: [...holder.nameKeys], registrations: [] }];
  for (const registration of registrations) {
    const known = people.find(({ names }) => memberIdNamesLifter({ memberId, name: registration.name }, names));
    if (known) {
      if (known.lifter === null) known.names.push(registration.name);
      known.registrations.push(registration);
    } else {
      people.push({ lifter: null, names: [registration.name], registrations: [registration] });
    }
  }
  return people.filter((person) => person.registrations.length > 0).map(({ lifter, registrations: own }) => ({ lifter, registrations: own }));
}

export const isMemberOf = (member: EliteMember, wso: string) => normalizeName(member.wso) === normalizeName(wso);

export type EliteRow = {
  name: string;
  date: string;
  meet: string;
  division: string;
  gender: Gender;
  group: EliteGroup;
  age: number;
  body_weight: number;
  snatch_best: number;
  cj_best: number;
  total: number;
  score: number;
  weight_class: string | null;
  standard_a: number | null;
};

export type EliteListAnswer = { method: EliteMethod; men: EliteRow[]; women: EliteRow[] };

export type EliteRanking = { men: EliteRow[]; women: EliteRow[] };

export type EliteAnswer = {
  wso: string;
  from: string;
  to: string;
  members: number;
  lists: Record<EliteList, EliteListAnswer>;
  rankings: Record<EliteList, Partial<Record<EliteMethod, EliteRanking>>>;
};

export type MemberResult = { row: RankedFields; member: EliteMember };

export type LinkedMember = { memberKey: string; member: EliteMember; lifter: string | null };

export const isLinkedMemberOrNull = (value: unknown): value is { member: EliteMember; lifter: string | null } | null =>
  value === null || (isRecord(value) && isEliteMember(value.member) && (value.lifter === null || typeof value.lifter === 'string'));

const mayBeOnePerson = (a: EliteMember, b: EliteMember) =>
  a.gender === b.gender && a.birthYear !== null && b.birthYear !== null && Math.abs(a.birthYear - b.birthYear) <= 1;

export function withoutLotNumberRepeats(namesakes: readonly LinkedMember[], soleLifter: string | null): LinkedMember[] {
  const known = namesakes.filter(({ lifter }) => lifter !== null && (soleLifter === null || lifter === soleLifter));
  return namesakes.filter((namesake, index) => {
    if (namesake.lifter !== null) return namesakes.findIndex(({ lifter }) => lifter === namesake.lifter) === index;
    if (known.some((other) => mayBeOnePerson(namesake.member, other.member))) return false;
    known.push(namesake);
    return true;
  });
}

export const ownerOfResult = (
  members: readonly LinkedMember[],
  row: Pick<RankedFields, 'lifter_id' | 'sole_lifter_id'>,
  soleLifter: string | null,
  nameHasLinkedResults: boolean,
): LinkedMember | null =>
  entriesOfLifter(members, countedLifterOf(row), soleLifter, (member) => member.lifter, !nameHasLinkedResults && members.length === 1)[0] ?? null;

const groupMethod = (group: EliteList, method: EliteMethod) => group === 'masters' && method === 'qpoints' ? 'qmasters' : method;

export function scoreResult(
  { row, member }: MemberResult,
  list: EliteList,
  method: EliteMethod,
  tables: ReadonlyMap<string, ClassTable>,
): EliteRow | null {
  if (row.federation !== 'USAW' || !plausible(row) || !(row.total > 0)) return null;
  if (member.birthYear === null) return null;
  const age = Number(row.date.slice(0, 4)) - member.birthYear;
  const group = groupOfAge(age);
  if (group === null || (list !== 'overall' && list !== group)) return null;
  const gender = parseDivision(row.age).gender ?? member.gender;
  if (gender === null) return null;

  let score: number | null = null;
  let standard: { weightClass: string; standardA: number } | null = null;
  switch (groupMethod(group, method)) {
    case 'percentA':
      standard = standardFor(tables, group, gender, row.body_weight);
      score = standard && (row.total / standard.standardA) * 100;
      break;
    case 'sinclair':
      score = sinclair(row.total, row.body_weight, gender);
      break;
    case 'qpoints':
      if (group === 'youth') return null;
      score = qpoints(row.total, row.body_weight, gender);
      break;
    case 'qmasters':
      score = qmasters(row.total, row.body_weight, gender, age);
      break;
  }
  if (score === null || !(score > 0)) return null;
  return {
    name: member.name,
    date: row.date,
    meet: row.meet,
    division: row.age,
    gender,
    group,
    age,
    body_weight: row.body_weight,
    snatch_best: row.snatch_best,
    cj_best: row.cj_best,
    total: row.total,
    score,
    weight_class: standard?.weightClass ?? null,
    standard_a: standard?.standardA ?? null,
  };
}

const beats = (next: EliteRow, current: EliteRow) => next.score > current.score || (next.score === current.score && next.date < current.date);

const ranked = (rows: Map<string, EliteRow>) =>
  [...rows.values()].sort((a, b) => b.score - a.score || compareBytes(a.date, b.date) || compareBytes(a.name, b.name)).slice(0, ELITE_LIST_SIZE);

export function rankAll(
  results: readonly (MemberResult & { memberKey: string })[],
  methods: EliteMethods,
  tables: ReadonlyMap<string, ClassTable>,
): Pick<EliteAnswer, 'lists' | 'rankings'> {
  const rankings = completeRecord(ELITE_LISTS, (list): Partial<Record<EliteMethod, EliteRanking>> =>
    completeRecord(ELITE_METHOD_CHOICES[list], (): EliteRanking => ({ men: [], women: [] })),
  );
  for (const method of ELITE_METHOD_CHOICES.overall) {
    const best = completeRecord(ELITE_LISTS, () => ({ Men: new Map<string, EliteRow>(), Women: new Map<string, EliteRow>() }));
    for (const result of results) {
      const row = scoreResult(result, 'overall', method, tables);
      if (row === null) continue;
      for (const rows of [best.overall[row.gender], best[row.group][row.gender]]) {
        const current = rows.get(result.memberKey);
        if (current === undefined || beats(row, current)) rows.set(result.memberKey, row);
      }
    }
    for (const list of ELITE_LISTS) {
      const key = groupMethod(list, method);
      if (ELITE_METHOD_CHOICES[list].includes(key)) rankings[list][key] = { men: ranked(best[list].Men), women: ranked(best[list].Women) };
    }
  }
  const lists = completeRecord(ELITE_LISTS, (list) => {
    const asked = rankings[list][methods[list]];
    if (asked === undefined) throw new Error(`the ${list} list was not ranked by ${methods[list]}`);
    return { method: methods[list], men: asked.men, women: asked.women };
  });
  return { lists, rankings };
}

export type EliteArgs = { wso: string; from: string; to: string; methods?: Partial<Record<EliteList, string>> };
export type CheckedEliteArgs = { wso: string; from: string; to: string; methods: EliteMethods };

export function checkEliteArgs(args: EliteArgs): CheckedEliteArgs {
  const wso = requireNonEmpty('wso', args.wso).trim();
  requireDateRange(args, { years: MAX_LEADERBOARD_YEARS, subject: 'elite lists cover' });
  const methods = completeRecord(ELITE_LISTS, (list) => {
    const choices = ELITE_METHOD_CHOICES[list];
    const asked = args.methods?.[list];
    const chosen = asked === undefined ? choices[0] : choices.find((choice) => choice === asked);
    if (chosen === undefined) throw apiError(400, `${list} can be scored by ${choices.join(', ')}, not "${asked}"`);
    return chosen;
  });
  return { wso, from: args.from, to: args.to, methods };
}
