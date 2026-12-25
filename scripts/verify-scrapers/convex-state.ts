import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { TableNames } from '../../convex/_generated/dataModel';
import { errorMessage } from '../../convex/lib/errors';
import { ScriptError } from '../effects/script-error';
import type { Row } from './jobs';
import type { TableRows } from './memory-convex';

const READ_ONLY_ENDPOINT = '/api/query';
const TABLE_PAGE = '_system/cli/tableData';
const PAGE_ROWS = 4_000;
const READ_TIMEOUT_MS = 60_000;

export type Deployment = { name: string; production: boolean; url: string; key: string };

const DEPLOY_KEYS = { dev: 'DEV_CONVEX_DEPLOY_KEY', prod: 'PROD_CONVEX_DEPLOY_KEY' } as const;

export function deploymentOf(production: boolean, env: Readonly<Record<string, string | undefined>>): Deployment {
  const variable = production ? DEPLOY_KEYS.prod : DEPLOY_KEYS.dev;
  const key = env[variable];
  if (!key) throw new ScriptError({ message: `${variable} is not set: it is the deploy key the current rows are read with` });
  const [, type, name] = /^(dev|prod):([a-z]+-[a-z]+-\d+)\|/.exec(key) ?? [];
  if (!type || !name) throw new ScriptError({ message: `${variable} is not a deploy key of the form <dev|prod>:<deployment>|<secret>` });
  if ((type === 'prod') !== production) throw new ScriptError({ message: `${variable} is a ${type} key` });
  return { name, production, url: `https://${name}.convex.cloud`, key };
}

const TablePage = Schema.Struct({
  status: Schema.Literal('success'),
  value: Schema.Struct({ page: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)), isDone: Schema.Boolean, continueCursor: Schema.String }),
});
const decodePage = Schema.decodeUnknownEffect(TablePage);

const readPage = Effect.fnUntraced(function* ({ url, key }: Deployment, table: TableNames, cursor: string | null) {
  const answer = yield* Effect.tryPromise({
    try: async (signal) => {
      const response = await fetch(`${url}${READ_ONLY_ENDPOINT}`, {
        method: 'POST',
        headers: { Authorization: `Convex ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ path: TABLE_PAGE, format: 'convex_encoded_json', args: [{ table, order: 'asc', paginationOpts: { cursor, numItems: PAGE_ROWS } }] }),
        signal,
      });
      return (await response.json()) as unknown;
    },
    catch: (cause) => new ScriptError({ message: `could not read ${table}: ${errorMessage(cause)}`, cause }),
  }).pipe(Effect.timeoutOrElse({ duration: READ_TIMEOUT_MS, orElse: () => Effect.fail(new ScriptError({ message: `reading ${table} took over ${READ_TIMEOUT_MS / 1000}s` })) }));
  return yield* decodePage(answer).pipe(Effect.mapError(() => new ScriptError({ message: `Convex refused to read ${table}: ${JSON.stringify(answer).slice(0, 300)}` })));
});

const readTable = Effect.fnUntraced(function* (deployment: Deployment, table: TableNames) {
  const rows: Row[] = [];
  let cursor: string | null = null;
  for (;;) {
    const { value }: typeof TablePage.Type = yield* readPage(deployment, table, cursor);
    rows.push(...value.page);
    if (value.isDone) return rows;
    cursor = value.continueCursor;
  }
});

export const readTables = Effect.fnUntraced(function* (deployment: Deployment, tables: readonly TableNames[]) {
  const read: TableRows = {};
  for (const table of tables) read[table] = yield* readTable(deployment, table);
  return read;
});
