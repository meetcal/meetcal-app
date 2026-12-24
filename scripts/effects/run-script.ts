import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';

import { messageOf, UsageError } from './script-error';

const FAILED_EXIT_CODE = 1;
const USAGE_EXIT_CODE = 2;

export type ScriptOutcome = { exitCode: number; message: string | null };

export const outcomeOf = (exit: Exit.Exit<number, unknown>): ScriptOutcome => {
  if (Exit.isSuccess(exit)) return { exitCode: exit.value, message: null };
  const error = Cause.squash(exit.cause);
  return { exitCode: error instanceof UsageError ? USAGE_EXIT_CODE : FAILED_EXIT_CODE, message: messageOf(error) };
};

export const runScript = async (script: Effect.Effect<number, unknown>, prefix = ''): Promise<void> => {
  const { exitCode, message } = outcomeOf(await Effect.runPromiseExit(script));
  if (message !== null) console.error(`${prefix}${message}`);
  process.exitCode = exitCode;
};
