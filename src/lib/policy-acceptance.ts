import * as Effect from 'effect/Effect';

import { MeetCalApiError } from '@/lib/api/meetcal-api';
import { policyAcceptanceRecorded } from '@/lib/api/policy-acceptances-api';
import { createWriteChain, inTurn } from '@/lib/data/write-chain';
import { logged, removeStored, storedText, storeJson } from '@/lib/device-storage';
import { attempting, bugsAsFailures } from '@/lib/effects';
import { isRecord } from '@/lib/is-record';

export const POLICY_ACCEPTANCES_KEY = '@policy_acceptances_to_record';

type Acceptance = { acceptedAt: number; userId: string | null };

type SignedInUser = { userId: string; getToken: () => Promise<string | null> };

const storedAcceptances = createWriteChain();

const isAcceptance = (value: unknown): value is Acceptance =>
  isRecord(value) && typeof value.acceptedAt === 'number' && Number.isFinite(value.acceptedAt) && (value.userId === null || typeof value.userId === 'string');

function parseAcceptances(raw: string | null): Acceptance[] {
  if (raw === null) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isAcceptance) : [];
  } catch {
    return [];
  }
}

const toRecord = storedText(POLICY_ACCEPTANCES_KEY).pipe(Effect.map(parseAcceptances));

const stored = (acceptances: readonly Acceptance[]) =>
  acceptances.length === 0 ? removeStored(POLICY_ACCEPTANCES_KEY) : storeJson(POLICY_ACCEPTANCES_KEY, acceptances);

const ofKnownUsers = (acceptances: readonly Acceptance[]) => acceptances.filter(({ userId }) => userId !== null);

export const policiesAgreed = (acceptedAt: number) =>
  inTurn(storedAcceptances, toRecord.pipe(Effect.flatMap((waiting) => stored([...ofKnownUsers(waiting), { acceptedAt, userId: null }]))));

export const signUpAbandoned = inTurn(
  storedAcceptances,
  toRecord.pipe(Effect.flatMap((waiting) => (waiting.some(({ userId }) => userId === null) ? stored(ofKnownUsers(waiting)) : Effect.void))),
).pipe(bugsAsFailures, Effect.catch(logged('[policies] could not forget an unused agreement', 'warn')));

const willAlwaysBeRefused = (failure: unknown) => failure instanceof MeetCalApiError && (failure.status === 400 || failure.status === 403);

const recordFor = Effect.fnUntraced(function* ({ userId, getToken }: SignedInUser) {
  const waiting = (yield* toRecord).map((acceptance) => ({ ...acceptance, userId: acceptance.userId ?? userId }));
  const own = waiting.filter((acceptance) => acceptance.userId === userId);
  if (own.length === 0) return;
  yield* stored(waiting);
  const token = yield* attempting(getToken);
  for (const { acceptedAt } of own) {
    yield* policyAcceptanceRecorded(token, acceptedAt).pipe(
      Effect.catch((failure) =>
        willAlwaysBeRefused(failure) ? logged('[policies] the server refused an agreement')(failure) : Effect.fail(failure),
      ),
    );
  }
  yield* stored(waiting.filter((acceptance) => acceptance.userId !== userId));
});

export const agreedPoliciesRecorded = (user: SignedInUser) =>
  inTurn(storedAcceptances, recordFor(user)).pipe(
    bugsAsFailures,
    Effect.catch(logged('[policies] the agreement is not recorded yet; it is sent again later', 'warn')),
  );
