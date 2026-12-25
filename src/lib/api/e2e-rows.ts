import { isMaestroE2E } from '@/lib/e2e';
import type {
  ApiAdaptiveRecordRow,
  ApiIntlRankingRow,
  ApiNationalRankingRow,
  ApiQualifyingTotalCategory,
  ApiQualifyingTotalRow,
  ApiRecordCategory,
  ApiRecordRow,
  ApiStandardRow,
  ApiWsoRecordRow,
} from '@/lib/api/reference-api';

const SENIOR_MEN = { gender: 'Men', age_category: 'Senior' };
const SENIOR_MEN_88 = { ...SENIOR_MEN, weight_class: '88kg' };
const LIFT_RECORDS = { snatch_record: 150, cj_record: 180, total_record: 330 };
const E2E_EVENT = 'E2E Championships';
const E2E_WSO = 'E2E WSO';

const E2E_ROWS: ReadonlyMap<string, readonly unknown[]> = new Map<string, readonly unknown[]>([
  ['reference:recordCategories', [{ ...SENIOR_MEN, record_type: 'USAW' }] satisfies ApiRecordCategory[]],
  ['reference:records', [{ ...SENIOR_MEN_88, ...LIFT_RECORDS, record_type: 'USAW' }] satisfies ApiRecordRow[]],
  ['reference:wsoList', [E2E_WSO]],
  ['reference:wsoAgeGroups', [SENIOR_MEN.age_category]],
  ['reference:wsoRecords', [{ ...SENIOR_MEN, weight_class: '88', ...LIFT_RECORDS, wso: E2E_WSO }] satisfies ApiWsoRecordRow[]],
  ['reference:adaptiveRecords', [{ weight_class: '88', snatch: 150, cj: 180, total: 330 }] satisfies ApiAdaptiveRecordRow[]],
  ['reference:nationalRankings', [{ name: 'E2E Lifter', total: 330, rank: 1 }] satisfies ApiNationalRankingRow[]],
  ['reference:qualifyingTotalCategories', [{ ...SENIOR_MEN, event_name: E2E_EVENT }] satisfies ApiQualifyingTotalCategory[]],
  ['reference:qualifyingTotals', [{ ...SENIOR_MEN_88, event_name: E2E_EVENT, qualifying_total: 300 }] satisfies ApiQualifyingTotalRow[]],
  ['reference:standards', [{ ...SENIOR_MEN_88, standard_a: 340, standard_b: 320 }] satisfies ApiStandardRow[]],
  [
    'reference:intlRankings',
    [{ ...SENIOR_MEN_88, meet: E2E_EVENT, ranking: 1, name: 'E2E Lifter', total: 330, percent_a: 97 }] satisfies ApiIntlRankingRow[],
  ],
]);

export function e2eAnswer(fn: string): { json: string } | null {
  const rows = isMaestroE2E() ? E2E_ROWS.get(fn) : undefined;
  return rows ? { json: JSON.stringify(rows) } : null;
}
