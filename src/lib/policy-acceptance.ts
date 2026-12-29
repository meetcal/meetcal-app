import * as Effect from 'effect/Effect';

import { MeetCalApiError } from '@/lib/api/meetcal-api';
import { policyAcceptanceDue, policyAcceptanceRecorded } from '@/lib/api/policy-acceptances-api';
import { createWriteChain, inTurn } from '@/lib/data/write-chain';
import { logged, loggedAs, removeStored, storedText, storeJson } from '@/lib/device-storage';
import { attempting, bugsAsFailures } from '@/lib/effects';
import { isRecord } from '@/lib/is-record';

export const POLICY_ACCEPTANCES_KEY = '@policy_acceptances_to_record';
const ANSWER_KEY = '@policy_agreement_answer';

type Acceptance = { acceptedAt: number; userId: string };

type AgreeingUser = { userId: string; getToken: () => Promise<string | null> };

type SignedInUser = AgreeingUser & { accountCreatedAt: number };

const storedAcceptances = createWriteChain();

const isAcceptance = (value: unknown): value is Acceptance =>
  isRecord(value) && typeof value.acceptedAt === 'number' && Number.isFinite(value.acceptedAt) && typeof value.userId === 'string';

function parsed(raw: string | null): unknown {
  if (raw === null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function parseAcceptances(raw: string | null): Acceptance[] {
  const acceptances = parsed(raw);
  return Array.isArray(acceptances) ? acceptances.filter(isAcceptance) : [];
}

const toRecord = storedText(POLICY_ACCEPTANCES_KEY).pipe(Effect.map(parseAcceptances));

const waitingOf = (userId: string) =>
  inTurn(storedAcceptances, toRecord).pipe(Effect.map((waiting) => waiting.filter((acceptance) => acceptance.userId === userId)));

const lastAnswerFor = (userId: string) =>
  storedText(ANSWER_KEY).pipe(
    Effect.map((raw) => {
      const answer = parsed(raw);
      return isRecord(answer) && answer.userId === userId && typeof answer.isDue === 'boolean' ? answer.isDue : null;
    }),
    Effect.catch(loggedAs(null, '[policies] could not read the last answer', 'warn')),
  );

const answerForgotten = removeStored(ANSWER_KEY).pipe(Effect.catch(logged('[policies] could not forget the last answer', 'warn')));

const stored = (acceptances: readonly Acceptance[]) =>
  acceptances.length === 0 ? removeStored(POLICY_ACCEPTANCES_KEY) : storeJson(POLICY_ACCEPTANCES_KEY, acceptances);

export const policiesAgreed = ({ userId, getToken }: AgreeingUser, acceptedAt: number, isCurrent: () => boolean) =>
  inTurn(storedAcceptances, toRecord.pipe(Effect.flatMap((waiting) => stored([...waiting, { acceptedAt, userId }])))).pipe(
    Effect.catch(
      Effect.fnUntraced(function* (failure) {
        yield* logged('[policies] the device cannot hold the agreement; it is sent now', 'warn')(failure);
        const token = yield* attempting(getToken);
        if (!isCurrent()) return yield* Effect.fail(failure);
        yield* policyAcceptanceRecorded(token, acceptedAt);
      }),
    ),
    Effect.andThen(answerForgotten),
  );

export const agreementsForgotten = (userId: string) =>
  Effect.all([
    answerForgotten,
    inTurn(storedAcceptances, toRecord.pipe(Effect.flatMap((waiting) => stored(waiting.filter((acceptance) => acceptance.userId !== userId))))),
  ]);

const willAlwaysBeRefused = (failure: unknown) => failure instanceof MeetCalApiError && (failure.status === 400 || failure.status === 403);

const recordFor = Effect.fnUntraced(function* ({ userId, getToken }: SignedInUser) {
  const own = yield* waitingOf(userId);
  if (own.length === 0) return;
  const token = yield* attempting(getToken);
  for (const { acceptedAt } of own) {
    yield* policyAcceptanceRecorded(token, acceptedAt).pipe(
      Effect.catch((failure) =>
        willAlwaysBeRefused(failure) ? logged('[policies] the server refused an agreement')(failure) : Effect.fail(failure),
      ),
    );
  }
  const isSent = (acceptance: Acceptance) => own.some(({ userId: owner, acceptedAt }) => owner === acceptance.userId && acceptedAt === acceptance.acceptedAt);
  yield* inTurn(storedAcceptances, toRecord.pipe(Effect.flatMap((waiting) => stored(waiting.filter((acceptance) => !isSent(acceptance))))));
});

const localAnswerFor = (userId: string) =>
  Effect.all([lastAnswerFor(userId), waitingOf(userId)]).pipe(
    Effect.map(([last, waiting]) => (waiting.length > 0 ? false : last)),
    bugsAsFailures,
    Effect.catch(loggedAs(null, '[policies] could not check pending agreements', 'warn')),
  );

const agreementIsDue = Effect.fnUntraced(function* ({ userId, accountCreatedAt, getToken }: SignedInUser) {
  const last = yield* localAnswerFor(userId);
  if (last === false) return false;
  const isDue = yield* policyAcceptanceDue(yield* attempting(getToken), accountCreatedAt);
  if (isDue !== last) {
    yield* storeJson(ANSWER_KEY, { userId, isDue }).pipe(Effect.catch(logged('[policies] could not keep the answer', 'warn')));
  }
  return isDue;
});

export const agreementKnownDue = (userId: string) => localAnswerFor(userId).pipe(Effect.map((last) => last === true));

export const agreementStillDue = (user: SignedInUser) =>
  recordFor(user).pipe(
    bugsAsFailures,
    Effect.catch(logged('[policies] the agreement is not recorded yet; it is sent again later', 'warn')),
    Effect.andThen(agreementIsDue(user)),
    bugsAsFailures,
    Effect.catch(loggedAs(null, '[policies] could not tell whether the agreement is due; it is checked again later', 'warn')),
  );
