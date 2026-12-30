import * as Effect from 'effect/Effect';

import { isAgeGroup, type AgeGroup } from '@/lib/age-group';
import { ageAsked, ageMustBeAsked } from '@/lib/age-signal';
import { logged, loggedAs, storedText, storeJson } from '@/lib/device-storage';
import { bugsAsFailures } from '@/lib/effects';
import { isRecord } from '@/lib/is-record';
import { deviceAgeKnown, deviceAgeSettled } from '@/lib/known-age';
import { SPLASH_HOLD_MAX_MS } from '@/lib/startup-splash';

export const AGE_ANSWER_KEY = '@age_group_answer';

const DAY_MS = 24 * 60 * 60 * 1000;
export const AGE_RECHECK_AFTER_MS = 30 * DAY_MS;
export const DECLINED_RECHECK_AFTER_MS = 90 * DAY_MS;

type AgeAnswer = { group: AgeGroup | null; askedAt: number; declined: boolean };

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

export const ageChecked: Effect.Effect<void> = Effect.gen(function* () {
  const last = yield* lastAnswer;
  if (last) {
    deviceAgeKnown(last.group);
    deviceAgeSettled();
  }
  if (!(yield* ageMustBeAsked)) return;
  if (last && isRecent(last, Date.now())) return;
  yield* Effect.sleep(SPLASH_HOLD_MAX_MS);
  const shared = yield* ageAsked;
  const group = shared ?? last?.group ?? null;
  deviceAgeKnown(group);
  yield* storeJson(AGE_ANSWER_KEY, { group, askedAt: Date.now(), declined: shared === null }).pipe(
    Effect.catch(logged('[age] could not keep the answer', 'warn')),
  );
}).pipe(
  bugsAsFailures,
  Effect.catch(logged('[age] no answer; it is asked again next launch', 'warn')),
  Effect.ensuring(Effect.sync(deviceAgeSettled)),
);
