import * as Effect from 'effect/Effect';
import { expect, it } from 'vitest';

import { pdfResource } from '../../scripts/effects/pdf';
import { ScriptError } from '../../scripts/effects/script-error';

const releasedBy = async (use: Effect.Effect<unknown, ScriptError>) => {
  const released: string[] = [];
  const resource = (name: string) => pdfResource(() => ({ destroy: () => { released.push(name); } }));
  await Effect.runPromiseExit(resource('document').pipe(Effect.andThen(resource('page')), Effect.andThen(use), Effect.scoped));
  return released;
};

it.each([
  ['the pages were read', Effect.void],
  ['reading a page failed', Effect.fail(new ScriptError({ message: 'unreadable page' }))],
])('releases a page before its document when %s', async (_outcome, use) => {
  await expect(releasedBy(use)).resolves.toEqual(['page', 'document']);
});

it('fails with the reason a PDF could not be opened', async () => {
  const open = () => { throw new Error('no objects found'); };
  await expect(Effect.runPromise(Effect.scoped(pdfResource(open)))).rejects.toMatchObject({ _tag: 'ScriptError', message: 'no objects found' });
});
