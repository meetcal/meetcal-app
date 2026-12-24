import { spawn } from 'node:child_process';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';

import { CommandNotStarted, exitOf, isRunning, runCommand, spawnCommand } from './child-process';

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
    const child = await Effect.runPromise(spawnCommand(process.execPath, ['-e', ''], { stdio: 'ignore' }));
    expect(() => child.emit('error', new Error('kill EPERM'))).not.toThrow();
    expect(await Effect.runPromise(exitOf('node', child))).toBe(0);
  });
});

describe('exitOf', () => {
  it('leaves the command running when the wait is interrupted', async () => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    try {
      const exit = await Effect.runPromiseExit(exitOf('node', child).pipe(Effect.timeout(20)));
      expect(Exit.isFailure(exit)).toBe(true);
      expect(isRunning(child)).toBe(true);
      expect(child.listenerCount('exit')).toBe(0);
    } finally {
      child.kill('SIGKILL');
    }
  });
});
