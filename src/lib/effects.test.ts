import * as Effect from 'effect/Effect';

import { MeetCalApiError } from '@/lib/api/meetcal-api';
import { StorageFailed } from '@/lib/device-storage';
import { attempting, caught, promised } from '@/lib/effects';

const rejection = (failure: unknown) => promised(Effect.fail(failure)).catch((error: unknown) => error);

describe('promised', () => {
  it('rejects with what was thrown when the failure wraps it', async () => {
    const thrown = new Error('disk');
    await expect(rejection(new StorageFailed(caught(thrown)))).resolves.toBe(thrown);
    await expect(rejection(new StorageFailed(caught('SQLITE_FULL')))).resolves.toBe('SQLITE_FULL');
    await expect(rejection(new StorageFailed(caught(undefined)))).resolves.toBeUndefined();
  });

  it('rejects with the failure itself when it wraps nothing', async () => {
    const refused = new MeetCalApiError('refused', 403, '');
    await expect(rejection(refused)).resolves.toBe(refused);
  });
});

describe('attempting', () => {
  it('leaves an optional parameter of the work unset', async () => {
    const work = (options?: unknown) => Promise.resolve(options ?? 'unset');
    await expect(promised(attempting(work))).resolves.toBe('unset');
  });
});
