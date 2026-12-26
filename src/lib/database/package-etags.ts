import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';

import { isRecord } from '@/lib/is-record';
import type { MeetName } from '@/data/types/meet';
import { createWriteChain, inTurn } from '@/lib/data/write-chain';
import { logged, loggedAs, removeStored, storedText, storeJson } from '@/lib/device-storage';

export const PACKAGE_ETAG_STORAGE_KEY = '@meet_package_etag_v1';

function parsePackageEtags(raw: string): Record<string, string> {
  const etags: Record<string, string> = {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return etags;
    for (const [meet, etag] of Object.entries(parsed)) {
      if (typeof etag === 'string' && etag.length > 0) etags[meet] = etag;
    }
  } catch (error) {
    console.error('Stored package etags are not valid JSON:', error);
  }
  return etags;
}

export const storedPackageEtags = storedText(PACKAGE_ETAG_STORAGE_KEY).pipe(Effect.map((raw) => (raw ? parsePackageEtags(raw) : {})));

export const storedPackageEtag = (meet: MeetName) =>
  storedPackageEtags.pipe(
    Effect.map((etags) => {
      const etag = etags[meet];
      return typeof etag === 'string' && etag.length > 0 ? etag : null;
    }),
    Effect.catch(loggedAs(null, 'Error reading package etags:')),
  );

const packageEtagWrites = createWriteChain();

const etagChanged = Effect.fnUntraced(function* (meet: MeetName, etag: string | null) {
  const stored = yield* Effect.result(storedPackageEtags);
  if (Result.isFailure(stored)) {
    yield* logged('Could not read the package etags before changing one:')(stored.failure);
    if (!etag) yield* removeStored(PACKAGE_ETAG_STORAGE_KEY);
    return;
  }
  const etags = stored.success;
  if (etag) {
    etags[meet] = etag;
  } else {
    delete etags[meet];
  }
  yield* storeJson(PACKAGE_ETAG_STORAGE_KEY, etags).pipe(Effect.catch(logged('Error saving package etags:')));
});

export const packageEtagSaved = (meet: MeetName, etag: string | null) => inTurn(packageEtagWrites, etagChanged(meet, etag));

export const packageEtagCleared = (meet: MeetName) => packageEtagSaved(meet, null);

export const allPackageEtagsCleared = inTurn(packageEtagWrites, removeStored(PACKAGE_ETAG_STORAGE_KEY));
