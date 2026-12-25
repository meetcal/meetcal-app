import type { ValidatorJSON } from 'convex/values';
import * as ingest from '../convex/ingest';
import schema, { lifterLinkFields } from '../convex/schema';

const LARGEST_KEY_FIELDS = 3;

const FINDS_STORED_ROWS = ['deleteLiftingResults.keys', 'linkLifterResults.names.histories.results', 'pruneEventResults.keep'];

const LINKED_LATER = Object.keys(lifterLinkFields);

const ADDED_BY_HAND = ['venueMapPdfUrl', 'venueMapAppleUrl', 'timeZoneLocked'];

const SET_BY_THE_MUTATION_OR_LATER: Record<string, readonly string[]> = {
  'upsertLiftingResults.rows': LINKED_LATER,
  'removeWchResultCopies.files.pairs.expected': LINKED_LATER,
  'settleWchResultFile.rows': LINKED_LATER,
  'settleWchResultFile.file': ['attempts', 'firstSeenAt', 'checkedAt'],
  'syncUsamwEvents.events': ['venueStreet', 'venueZip', ...ADDED_BY_HAND, 'status', 'federation', 'sourceName', 'sourceId', 'updatedAt'],
  'upsertMeets.rows': [...ADDED_BY_HAND, 'sourceName', 'updatedAt'],
  'replaceIntlRankingsGroup.rankings': ['legacyId', 'meet', 'gender', 'ageCategory'],
  'replaceQualifyingTotalSet.rows': ['federation', 'eventName'],
};

type RowArgument = { argument: string; fields: string[] };

function rowArguments(node: ValidatorJSON, argument: string): RowArgument[] {
  if (node.type === 'array') return rowArguments(node.value, argument);
  if (node.type === 'union') return node.value.flatMap((member) => rowArguments(member, argument));
  if (node.type !== 'object') return [];
  const nested = Object.entries(node.value).flatMap(([name, { fieldType }]) => rowArguments(fieldType, `${argument}.${name}`));
  return [{ argument, fields: Object.keys(node.value) }, ...nested];
}

type Registered = { exportArgs(): string };

const isRegistered = (value: unknown): value is Registered => typeof value === 'function' && 'exportArgs' in value;

const tables = Object.entries(schema.tables).map(([table, { validator }]) => ({ table, columns: Object.keys(validator.fields) }));

function closestTable(fields: readonly string[]) {
  const [closest] = tables
    .filter(({ columns }) => fields.every((field) => columns.includes(field)))
    .map(({ table, columns }) => ({ table, leftOut: columns.filter((column) => !fields.includes(column)) }))
    .sort((a, b) => a.leftOut.length - b.leftOut.length);
  return closest;
}

const writers = Object.entries(ingest)
  .flatMap(([name, value]) => (isRegistered(value) ? rowArguments(JSON.parse(value.exportArgs()) as ValidatorJSON, name) : []))
  .filter(({ argument, fields }) => fields.length > LARGEST_KEY_FIELDS && !FINDS_STORED_ROWS.includes(argument))
  .flatMap(({ argument, fields }) => {
    const closest = closestTable(fields);
    return closest ? [{ argument, ...closest }] : [];
  });

describe('row arguments of the ingest mutations', () => {
  it('finds the arguments that take whole rows', () => {
    expect(writers.map(({ argument, table }) => `${argument} -> ${table}`).sort()).toEqual([
      'recordSport80Entrants.rows -> sport80_entrants',
      'removeWchResultCopies.files.pairs.expected -> lifting_results',
      'replaceIntlRankingsGroup.rankings -> intl_rankings',
      'replaceMeetAthletes.rows -> athletes',
      'replaceMeetSchedule.rows -> session_schedule',
      'replaceQualifyingTotalSet.rows -> qualifying_totals',
      'replaceRecordSet.rows -> records',
      'replaceWsoRecordSet.rows -> wso_records',
      'settleWchResultFile.file -> wch_result_files',
      'settleWchResultFile.rows -> lifting_results',
      'syncUsamwEvents.events -> meets',
      'upsertEntryAthletes.rows -> sport80_entrants',
      'upsertLiftingResults.rows -> lifting_results',
      'upsertMeets.rows -> meets',
      'upsertRecords.rows -> records',
      'upsertStandards.rows -> standards',
    ]);
  });

  it.each(writers.map((writer) => [writer.argument, writer.table, writer.leftOut] as const))('%s takes every field of %s but the ones listed here', (argument, _table, leftOut) => {
    expect([...leftOut].sort()).toEqual([...(SET_BY_THE_MUTATION_OR_LATER[argument] ?? [])].sort());
  });
});
