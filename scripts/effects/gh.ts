import { execFileSync } from 'node:child_process';
import * as Effect from 'effect/Effect';

import { attempt, type ScriptError } from './script-error';

export type Gh = (args: readonly string[]) => Effect.Effect<string, ScriptError>;

export const runGh: Gh = (args) =>
  attempt(() => execFileSync('gh', [...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }));

export const dryRunGh =
  (log: (line: string) => void): Gh =>
  (args) =>
    Effect.sync(() => {
      log(`[dry run] gh ${args.map((arg) => JSON.stringify(arg)).join(' ')}`);
      return args[0] === 'issue' && args[1] === 'list' ? '[]' : '';
    });
