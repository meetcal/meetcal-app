import * as Effect from 'effect/Effect';

import { assertHasFields, nullableNumber, nullableString, validateRows, validateStringList } from '@/lib/api/api-validators';
import { copiedList, freshlyRead, revalidated } from '@/lib/api/revalidated-reads';

export type ApiRecordRow = {
  age_category: string | null;
  gender: string | null;
  weight_class: string | null;
  record_type: string | null;
  snatch_record: number | null;
  cj_record: number | null;
  total_record: number | null;
};

export type ApiStandardRow = {
  age_category: string | null;
  gender: string | null;
  weight_class: string | null;
  standard_a: number | null;
  standard_b: number | null;
};

export type ApiQualifyingTotalRow = {
  event_name: string | null;
  age_category: string | null;
  gender: string | null;
  weight_class: string | null;
  qualifying_total: number | null;
};

export type ApiIntlRankingRow = {
  meet: string | null;
  ranking: number | null;
  name: string | null;
  weight_class: string | null;
  total: number | null;
  percent_a: number | null;
  gender: string | null;
  age_category: string | null;
};

export type ApiNationalRankingRow = {
  name: string | null;
  total: number | null;
  rank: number | null;
};

export type ApiWsoRecordRow = {
  wso: string | null;
  age_category: string | null;
  gender: string | null;
  weight_class: string | null;
  snatch_record: number | null;
  cj_record: number | null;
  total_record: number | null;
};

export type ApiAdaptiveRecordRow = {
  weight_class: string | null;
  snatch: number | null;
  cj: number | null;
  total: number | null;
};

function validateApiRecords(json: unknown): readonly Readonly<ApiRecordRow>[] {
  return validateRows(json, '/data/records', (row) => ({
    age_category: nullableString(row.age_category),
    gender: nullableString(row.gender),
    weight_class: nullableString(row.weight_class),
    record_type: nullableString(row.record_type),
    snatch_record: nullableNumber(row.snatch_record),
    cj_record: nullableNumber(row.cj_record),
    total_record: nullableNumber(row.total_record),
  }));
}

function validateApiStandards(json: unknown): readonly Readonly<ApiStandardRow>[] {
  return validateRows(json, '/data/standards', (row) => ({
    age_category: nullableString(row.age_category),
    gender: nullableString(row.gender),
    weight_class: nullableString(row.weight_class),
    standard_a: nullableNumber(row.standard_a),
    standard_b: nullableNumber(row.standard_b),
  }));
}

function validateApiQualifyingTotals(
  json: unknown,
): readonly Readonly<ApiQualifyingTotalRow>[] {
  return validateRows(json, '/data/qualifying-totals', (row) => ({
    event_name: nullableString(row.event_name),
    age_category: nullableString(row.age_category),
    gender: nullableString(row.gender),
    weight_class: nullableString(row.weight_class),
    qualifying_total: nullableNumber(row.qualifying_total),
  }));
}

function validateApiIntlRankings(json: unknown): readonly Readonly<ApiIntlRankingRow>[] {
  return validateRows(json, '/data/intl-rankings', (row) => ({
    meet: nullableString(row.meet),
    ranking: nullableNumber(row.ranking),
    name: nullableString(row.name),
    weight_class: nullableString(row.weight_class),
    total: nullableNumber(row.total),
    percent_a: nullableNumber(row.percent_a),
    gender: nullableString(row.gender),
    age_category: nullableString(row.age_category),
  }));
}

function validateApiNationalRankings(
  json: unknown,
): readonly Readonly<ApiNationalRankingRow>[] {
  const label = '/data/nat-rankings';
  return validateRows(json, label, (row) => ({
    name: nullableString(row.name),
    total: nullableNumber(row.total),
    rank: nullableNumber(assertHasFields(row, label, ['rank']).rank),
  }));
}

function validateApiWsoRecords(json: unknown): readonly Readonly<ApiWsoRecordRow>[] {
  return validateRows(json, '/data/wso/records', (row) => ({
    wso: nullableString(row.wso),
    age_category: nullableString(row.age_category),
    gender: nullableString(row.gender),
    weight_class: nullableString(row.weight_class),
    snatch_record: nullableNumber(row.snatch_record),
    cj_record: nullableNumber(row.cj_record),
    total_record: nullableNumber(row.total_record),
  }));
}

function validateApiAdaptiveRecords(
  json: unknown,
): readonly Readonly<ApiAdaptiveRecordRow>[] {
  return validateRows(json, '/data/adaptive', (row) => ({
    weight_class: nullableString(row.weight_class),
    snatch: nullableNumber(row.snatch),
    cj: nullableNumber(row.cj),
    total: nullableNumber(row.total),
  }));
}

export type RecordsFilter = { federation?: string; ageCategory?: string; gender?: string };

export const recordsTagged = (knownTag: string | null, filter: RecordsFilter = {}) =>
  revalidated('/data/records', 'reference:records', { ...filter }, validateApiRecords, { knownTag });

export const allRecords = Effect.suspend(() => freshlyRead('/data/records', 'reference:records', {}, validateApiRecords));

export type ApiRecordCategory = { record_type: string; gender: string; age_category: string };

function validateApiRecordCategories(json: unknown): readonly Readonly<ApiRecordCategory>[] {
  const rows = validateRows(json, '/data/record-categories', (row) => ({
    record_type: nullableString(row.record_type),
    gender: nullableString(row.gender),
    age_category: nullableString(row.age_category),
  }));
  return rows.filter(
    (row): row is Readonly<ApiRecordCategory> =>
      row.record_type !== null && row.gender !== null && row.age_category !== null,
  );
}

export const recordCategories = Effect.suspend(() =>
  freshlyRead('/data/record-categories', 'reference:recordCategories', {}, validateApiRecordCategories),
);

export type ApiQualifyingTotalCategory = { event_name: string; gender: string; age_category: string };

function validateApiQualifyingTotalCategories(json: unknown): readonly Readonly<ApiQualifyingTotalCategory>[] {
  const rows = validateRows(json, '/data/qualifying-total-categories', (row) => ({
    event_name: nullableString(row.event_name),
    gender: nullableString(row.gender),
    age_category: nullableString(row.age_category),
  }));
  return rows.filter(
    (row): row is Readonly<ApiQualifyingTotalCategory> =>
      row.event_name !== null && row.gender !== null && row.age_category !== null,
  );
}

export const qualifyingTotalCategories = Effect.suspend(() =>
  freshlyRead('/data/qualifying-total-categories', 'reference:qualifyingTotalCategories', {}, validateApiQualifyingTotalCategories),
);

export const standardsTagged = (knownTag: string | null) =>
  revalidated('/data/standards', 'reference:standards', {}, validateApiStandards, { knownTag });

export type QualifyingTotalsFilter = { event?: string; ageCategory?: string; gender?: string };

export const qualifyingTotalsTagged = (knownTag: string | null, filter: QualifyingTotalsFilter = {}) =>
  revalidated('/data/qualifying-totals', 'reference:qualifyingTotals', { ...filter }, validateApiQualifyingTotals, { knownTag });

export const intlRankingsTagged = (knownTag: string | null) =>
  revalidated('/data/intl-rankings', 'reference:intlRankings', {}, validateApiIntlRankings, { knownTag });

export const nationalRankingsTagged = (knownTag: string | null, federation: string, ageCategory: string) =>
  revalidated('/data/nat-rankings', 'reference:nationalRankings', { federation, ageCategory }, validateApiNationalRankings, { knownTag });

export const wsoRecordsTagged = (knownTag: string | null, wso: string, ageCategory?: string, gender?: string) =>
  revalidated('/data/wso/records', 'reference:wsoRecords', { wso, ageCategory, gender }, validateApiWsoRecords, { knownTag });

export const adaptiveRecords = (gender: string) =>
  freshlyRead('/data/adaptive', 'reference:adaptiveRecords', { gender }, validateApiAdaptiveRecords);

export const wsoListTagged = (knownTag: string | null) =>
  revalidated('/data/wso/', 'reference:wsoList', {}, (json) => validateStringList(json, '/data/wso/'), { knownTag }).pipe(Effect.map(copiedList));

export const wsoAgeGroups = (wso: string) =>
  freshlyRead('/data/wso/age-groups', 'reference:wsoAgeGroups', { wso }, (json) => validateStringList(json, '/data/wso/age-groups')).pipe(
    Effect.map((ageGroups) => [...ageGroups]),
  );
