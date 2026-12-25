import type { ValidatorJSON } from 'convex/values';
import * as ingest from '../convex/ingest';
import schema, { lifterLinkFields } from '../convex/schema';

const WRITTEN_BY_ANOTHER_FUNCTION: Record<string, readonly string[]> = { lifting_results: Object.keys(lifterLinkFields) };

type RowArgument = { argument: string; fields: string[] };

function rowArguments(node: ValidatorJSON, argument: string): RowArgument[] {
  if (node.type === 'array') return rowArguments(node.value, argument);
  if (node.type === 'union') return node.value.flatMap((member) => rowArguments(member, argument));
  if (node.type !== 'object') return [];
  const nested = Object.entries(node.value).flatMap(([name, { fieldType }]) => rowArguments(fieldType, `${argument}.${name}`));
  return [{ argument, fields: Object.keys(node.value) }, ...nested];
}

const tables = Object.entries(schema.tables).map(([table, { validator }]) => {
  const fields = Object.entries(validator.fields);
  return { table, fields: fields.map(([name]) => name), required: fields.filter(([, field]) => field.isOptional === 'required').map(([name]) => name) };
});

type Registered = { exportArgs(): string };

const isRegistered = (value: unknown): value is Registered => typeof value === 'function' && 'exportArgs' in value;

const writers = Object.entries(ingest)
  .flatMap(([name, value]) => (isRegistered(value) ? rowArguments(JSON.parse(value.exportArgs()) as ValidatorJSON, name) : []))
  .flatMap(({ argument, fields }) =>
    tables.filter(({ required }) => required.length > 0 && required.every((field) => fields.includes(field))).map((table) => ({ argument, fields, table })),
  );

describe('row arguments of the ingest mutations', () => {
  it('finds the mutations that take whole rows', () => {
    expect(writers.map(({ table }) => table.table)).toEqual(
      expect.arrayContaining(['athletes', 'lifting_results', 'records', 'session_schedule', 'sport80_entrants', 'standards', 'wso_records']),
    );
  });

  it.each(writers.map((writer) => [writer.argument, writer.table.table, writer] as const))('%s takes every field of %s', (_argument, _table, { fields, table }) => {
    const elsewhere = WRITTEN_BY_ANOTHER_FUNCTION[table.table] ?? [];
    expect(table.fields.filter((field) => !fields.includes(field) && !elsewhere.includes(field))).toEqual([]);
  });
});
