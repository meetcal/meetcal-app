import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';

import { errorMessage } from '../../convex/lib/errors';
import { NOT_STARTED_EXIT_CODE } from '../check/exit-status';
import { CommandNotStarted } from './child-process';
import { UsageError } from './script-error';

const FAILED_EXIT_CODE = 1;
const USAGE_EXIT_CODE = 2;

export type ScriptOutcome = { exitCode: number; message: string | null };

export const outcomeOf = (exit: Exit.Exit<number, unknown>, prefix = ''): ScriptOutcome => {
  if (Exit.isSuccess(exit)) return { exitCode: exit.value, message: null };
  const error = Cause.squash(exit.cause);
  if (error instanceof UsageError) return { exitCode: USAGE_EXIT_CODE, message: error.message };
  return {
    exitCode: error instanceof CommandNotStarted ? NOT_STARTED_EXIT_CODE : FAILED_EXIT_CODE,
    message: `${prefix}${errorMessage(error)}`,
  };
};

export const runScript = async (script: Effect.Effect<number, unknown>, prefix = ''): Promise<void> => {
  process.exitCode = FAILED_EXIT_CODE;
  const { exitCode, message } = outcomeOf(await Effect.runPromiseExit(script), prefix);
  if (message !== null) console.error(message);
  process.exitCode = exitCode;
};
