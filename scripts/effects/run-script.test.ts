import * as Effect from 'effect/Effect';

import { CommandNotStarted } from './child-process';
import { outcomeOf } from './run-script';
import { attempt, ScriptError, UsageError } from './script-error';

const outcome = async (script: Effect.Effect<number, unknown>) => outcomeOf(await Effect.runPromiseExit(script), 'probe: ');

describe('outcomeOf', () => {
  it('exits with the status a script answers', async () => {
    expect(await outcome(Effect.succeed(7))).toEqual({ exitCode: 7, message: null });
  });

  it('exits 2 for a usage error, without the prefix', async () => {
    expect(await outcome(Effect.fail(new UsageError({ message: 'Usage: x' })))).toEqual({ exitCode: 2, message: 'Usage: x' });
  });

  it('exits 127, as a shell does, for a command that could not start', async () => {
    const script = Effect.fail(new CommandNotStarted({ message: 'could not start maestro' }));
    expect(await outcome(script)).toEqual({ exitCode: 127, message: 'probe: could not start maestro' });
  });

  it('exits 1 with the message of a failure or a thrown error', async () => {
    expect(await outcome(Effect.fail(new ScriptError({ message: 'no report' })))).toEqual({ exitCode: 1, message: 'probe: no report' });
    const thrown = Effect.sync((): number => {
      throw new Error('unexpected');
    });
    expect(await outcome(thrown)).toEqual({ exitCode: 1, message: 'probe: unexpected' });
  });
});

describe('attempt', () => {
  it('turns a thrown error into a typed failure that keeps its cause', async () => {
    const cause = new Error('bad floors');
    const error = await Effect.runPromise(
      Effect.flip(
        attempt(() => {
          throw cause;
        }),
      ),
    );
    expect(error).toBeInstanceOf(ScriptError);
    expect(error).toMatchObject({ message: 'bad floors', cause });
  });
});
