import * as Effect from 'effect/Effect';

import { isAgeGroup, type KnownAgeGroup } from '@/lib/age-group';
import { lastAccountAgeLoaded } from '@/lib/account-age';
import { ageAsked, ageMustBeAsked } from '@/lib/age-signal';
import { appInFront } from '@/lib/app-in-front';
import { logged, loggedAs, removeStored, storedText, storeJson } from '@/lib/device-storage';
import { bugsAsFailures } from '@/lib/effects';
import { isRecord } from '@/lib/is-record';
import { deviceAgeKnown, deviceAgeSettled } from '@/lib/known-age';
import { SPLASH_HOLD_MAX_MS } from '@/lib/startup-splash';

export const AGE_ANSWER_KEY = '@age_group_answer';

const DAY_MS = 24 * 60 * 60 * 1000;
export const AGE_RECHECK_AFTER_MS = 30 * DAY_MS;
export const DECLINED_RECHECK_AFTER_MS = 90 * DAY_MS;

type AgeAnswer = { group: KnownAgeGroup | null; askedAt: number; declined: boolean };

function parsedAnswer(raw: string | null): AgeAnswer | null {
  if (raw === null) return null;
  const answer: unknown = JSON.parse(raw);
  if (!isRecord(answer) || typeof answer.askedAt !== 'number' || typeof answer.declined !== 'boolean') return null;
  if (answer.group !== null && !isAgeGroup(answer.group)) return null;
  return { group: answer.group, askedAt: answer.askedAt, declined: answer.declined };
}

const lastAnswer = storedText(AGE_ANSWER_KEY).pipe(
  Effect.map(parsedAnswer),
  bugsAsFailures,
  Effect.catch(loggedAs(null, '[age] could not read the last answer', 'warn')),
);

function isRecent({ askedAt, declined }: AgeAnswer, now: number): boolean {
  const age = now - askedAt;
  return age >= 0 && age < (declined ? DECLINED_RECHECK_AFTER_MS : AGE_RECHECK_AFTER_MS);
}

const answerForgotten = Effect.suspend(() => {
  deviceAgeKnown(null);
  return removeStored(AGE_ANSWER_KEY);
});

export const ageChecked: Effect.Effect<boolean> = Effect.gen(function* () {
  yield* lastAccountAgeLoaded;
  const last = yield* lastAnswer;
  if (last) {
    deviceAgeKnown(last.group);
    deviceAgeSettled();
  }
  const wasAskedLately = last !== null && isRecent(last, Date.now());
  if (!(yield* ageMustBeAsked)) {
    if (last && !wasAskedLately) yield* answerForgotten;
    return true;
  }
  if (wasAskedLately) return true;
  yield* Effect.sleep(SPLASH_HOLD_MAX_MS);
  yield* appInFront;
  const shared = yield* ageAsked;
  const group = shared ?? last?.group ?? null;
  deviceAgeKnown(group);
  yield* storeJson(AGE_ANSWER_KEY, { group, askedAt: Date.now(), declined: shared === null }).pipe(
    Effect.catch(logged('[age] could not keep the answer', 'warn')),
  );
  return true;
}).pipe(
  bugsAsFailures,
  Effect.catch(loggedAs(false, '[age] no answer; it is asked again when the app is next opened', 'warn')),
  Effect.ensuring(Effect.sync(deviceAgeSettled)),
);
