import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Option from 'effect/Option';

import { CommandNotStarted, isRunning, runCommand, spawnCommand } from './child-process';

const LOST_ERROR_AFTER_MS = 500;

const node = (script: string) => runCommand(process.execPath, ['-e', script], { stdio: 'ignore' });

describe('runCommand', () => {
  it('answers with the status the command exits with', async () => {
    expect(await Effect.runPromise(node('process.exit(3)'))).toBe(3);
  });

  it('answers with the shell status of a command a signal stopped', async () => {
    expect(await Effect.runPromise(node("process.kill(process.pid, 'SIGTERM')"))).toBe(143);
  });

  it('fails with a typed error when the command does not exist', async () => {
    const error = await Effect.runPromise(Effect.flip(runCommand('/nonexistent/meetcal-command', [], { stdio: 'ignore' })));
    expect(error).toBeInstanceOf(CommandNotStarted);
    expect(error.message).toContain('could not start /nonexistent/meetcal-command');
  });

  it('fails with the same typed error when the system refuses the command at once', async () => {
    const insideAFile = `${__filename}/command`;
    const error = await Effect.runPromise(Effect.flip(runCommand(insideAFile, [], { stdio: 'ignore' })));
    expect(error).toBeInstanceOf(CommandNotStarted);
    expect(error.message).toContain(`could not start ${insideAFile}`);
  });

  it('reports a command that cannot start wherever Effect pauses the script to let other work run', async () => {
    const statusAfter = (steps: number) =>
      Effect.gen(function* () {
        for (let step = 0; step < steps; step += 1) yield* Effect.sync(() => step);
        return yield* Effect.flip(runCommand('/nonexistent/meetcal-command', [], { stdio: 'ignore' }));
      }).pipe(Effect.timeoutOption(LOST_ERROR_AFTER_MS));
    const stepsAroundThePause = Array.from({ length: 120 }, (_, index) => 1_960 + index);
    const answers = await Effect.runPromise(Effect.forEach(stepsAroundThePause, (steps) => Effect.promise(() => Effect.runPromise(statusAfter(steps)))));
    expect(answers.filter(Option.isNone)).toHaveLength(0);
  });

  it('forwards a signal to the command and stops listening once it exits', async () => {
    const before = process.listenerCount('SIGHUP');
    const command = runCommand(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }, ['SIGHUP']);
    const signal = Effect.sync(() => process.emit('SIGHUP', 'SIGHUP')).pipe(Effect.delay(0));
    const [status] = await Effect.runPromise(Effect.all([command, signal], { concurrency: 'unbounded' }));
    expect(status).toBe(129);
    expect(process.listenerCount('SIGHUP')).toBe(before);
  });
});

describe('spawnCommand', () => {
  it('survives an error event that arrives when nothing waits for the command', async () => {
    const { child, exitStatus } = await Effect.runPromise(spawnCommand(process.execPath, ['-e', ''], { stdio: 'ignore' }));
    expect(await Effect.runPromise(exitStatus)).toBe(0);
    expect(() => child.emit('error', new Error('kill EPERM'))).not.toThrow();
  });

  it('still answers when the command exited before anything asked', async () => {
    const { child, exitStatus } = await Effect.runPromise(spawnCommand(process.execPath, ['-e', 'process.exit(4)'], { stdio: 'ignore' }));
    await new Promise((resolve) => child.once('close', resolve));
    expect(await Effect.runPromise(exitStatus)).toBe(4);
  });

  it('leaves the command running when a wait for it is interrupted', async () => {
    const { child, exitStatus } = await Effect.runPromise(
      spawnCommand(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }),
    );
    try {
      const exit = await Effect.runPromiseExit(exitStatus.pipe(Effect.timeout(20)));
      expect(Exit.isFailure(exit)).toBe(true);
      expect(isRunning(child)).toBe(true);
    } finally {
      child.kill('SIGKILL');
    }
  });
});
