import type { ObjectType } from 'convex/values';
import type { liftingResultsFields } from '../schema';
import { isPlausibleResult } from './plausible';
import { agreedWchWeight, contradictsWchBest, sharedAffiliation } from './wch';

type ResultFields = ObjectType<typeof liftingResultsFields>;

const ATTEMPT_NUMBERS = [1, 2, 3] as const;

function verifiedWeight(previous: number | undefined, incoming: number | undefined, guarded: boolean) {
  if (incoming === undefined) return previous;
  if (previous === undefined) return incoming;
  const agreed = agreedWchWeight(previous, incoming);
  if (agreed !== null) return agreed;
  if (guarded) throw new Error('conflicting Canadian bodyweights on a guarded replay');
  return incoming;
}

export function keepVerifiedLifts(incoming: ResultFields, previous: ResultFields, guard: boolean): ResultFields {
  const plausible = isPlausibleResult(previous);
  const guarded = guard && plausible;
  const { province, born, conflict } = sharedAffiliation([previous, incoming]);
  const result: ResultFields = {
    ...incoming,
    wchAffiliationConflict: conflict ? true : undefined,
    wchProvince: province,
    wchBirthYear: born,
    bodyWeight: verifiedWeight(previous.bodyWeight, incoming.bodyWeight, guarded),
  };
  if (guarded && previous.total !== undefined && incoming.total !== previous.total) throw new Error('conflicting partial or complete Canadian totals');
  for (const lift of ['snatch', 'cj'] as const) {
    const bestField = `${lift}Best` as const;
    const priorBest = previous[bestField];
    if (plausible && priorBest && !incoming[bestField]) {
      if (previous.total || incoming.total || ATTEMPT_NUMBERS.some((attempt) => incoming[`${lift}${attempt}`] !== undefined)) {
        throw new Error('conflicting partial Canadian result would clear a recorded best lift');
      }
      result[bestField] = priorBest;
    }
    const best = result[bestField];
    if (guarded && priorBest && best !== priorBest) throw new Error('conflicting partial or complete Canadian best lifts');
    if (
      contradictsWchBest(
        priorBest ?? 0,
        ATTEMPT_NUMBERS.map((number) => previous[`${lift}${number}`]),
      )
    )
      continue;
    for (const number of ATTEMPT_NUMBERS) {
      const field = `${lift}${number}` as const;
      if (previous[field] === undefined) continue;
      if (incoming[field] !== undefined) {
        if (guarded && previous[field] !== incoming[field]) throw new Error('conflicting Canadian attempts on a guarded replay');
        continue;
      }
      if (priorBest !== best) {
        if (!plausible) continue;
        throw new Error('conflicting partial Canadian result would clear a recorded attempt');
      }
      if (previous[field] > (best ?? 0)) continue;
      result[field] = previous[field];
    }
    if (
      contradictsWchBest(
        best ?? 0,
        ATTEMPT_NUMBERS.map((number) => result[`${lift}${number}`]),
      )
    )
      throw new Error('Canadian attempts contradict the recorded best lift');
  }
  if (!isPlausibleResult(result)) throw new Error('conflicting partial Canadian results cannot be combined');
  return result;
}
