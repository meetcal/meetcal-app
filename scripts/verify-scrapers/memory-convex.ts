import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { FunctionReference } from 'convex/server';
import { convexTest } from 'convex-test';
import * as Effect from 'effect/Effect';

import type { TableNames } from '../../convex/_generated/dataModel';
import schema from '../../convex/schema';
import { attempt, attemptAsync, type ScriptError } from '../effects/script-error';
import type { ActionRunner, Row } from './jobs';

const CONVEX_ROOT = join(import.meta.dirname, '../../convex');

const convexModules = () =>
  Object.fromEntries(
    readdirSync(CONVEX_ROOT, { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.[jt]s$/.test(file) && !file.endsWith('.d.ts'))
      .map((file) => [`/convex/${file}`, () => import(join(CONVEX_ROOT, file)) as Promise<Record<string, unknown>>]),
  );

const REFRESH_ALREADY_SCHEDULED = { name: 'refresh', scheduled: true, baseline: [] };
const SEED_BATCH_ROWS = 1_000;

export type StoredRow = Row & { _id: string };
export type TableRows = Partial<Record<TableNames, Row[]>>;

export type MemoryConvex = {
  runAction: ActionRunner;
  rows: (table: TableNames) => Effect.Effect<StoredRow[], ScriptError>;
};

export const withoutSystemFields = ({ _id, _creationTime, ...row }: Row) => row;

export const memoryConvex = Effect.fnUntraced(function* (seed: TableRows, extraArgs: Row = {}) {
  const backend = yield* attempt(() => convexTest(schema, convexModules()));
  yield* attemptAsync(() => backend.run((ctx) => ctx.db.insert('view_state', REFRESH_ALREADY_SCHEDULED)));
  for (const [table, rows] of Object.entries(seed) as [TableNames, Row[]][]) {
    for (let start = 0; start < rows.length; start += SEED_BATCH_ROWS) {
      const batch = rows.slice(start, start + SEED_BATCH_ROWS);
      yield* attemptAsync(() => backend.run(async (ctx) => {
        for (const row of batch) await ctx.db.insert(table, withoutSystemFields(row) as never);
      }));
    }
  }
  return {
    runAction: (action, args) => backend.action(action as FunctionReference<'action', 'internal'>, { ...args, ...extraArgs }),
    rows: (table) => attemptAsync(() => backend.run((ctx) => ctx.db.query(table).collect() as Promise<StoredRow[]>)),
  } satisfies MemoryConvex;
});
