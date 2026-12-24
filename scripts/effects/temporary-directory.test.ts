import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as Effect from 'effect/Effect';

import { temporaryDirectory } from './temporary-directory';

const usedBy = async (use: (directory: string) => Effect.Effect<unknown, unknown>) => {
  let used = '';
  await Effect.runPromiseExit(
    Effect.gen(function* () {
      used = yield* temporaryDirectory('meetcal-effects-test-');
      writeFileSync(join(used, 'file'), 'text');
      yield* use(used);
    }).pipe(Effect.scoped, Effect.timeout(200)),
  );
  return used;
};

describe('temporaryDirectory', () => {
  it('exists while it is used', async () => {
    let existed = false;
    await usedBy((directory) => Effect.sync(() => (existed = existsSync(directory))));
    expect(existed).toBe(true);
  });

  it.each([
    ['finishes', Effect.void],
    ['fails', Effect.fail('broken')],
    ['is interrupted', Effect.never],
  ])('is removed with its contents when the work %s', async (_how, work) => {
    const directory = await usedBy(() => work);
    expect(directory).toContain('meetcal-effects-test-');
    expect(existsSync(directory)).toBe(false);
  });
});
