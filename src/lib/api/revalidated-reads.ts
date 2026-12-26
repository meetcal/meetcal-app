import * as Effect from 'effect/Effect';
import type * as Result from 'effect/Result';

import { HTTP_VALIDATOR_CACHE_LIMIT, usableEtag, ValidatorCache, type ValidatorEntry } from '@/lib/api/http-cache';
import { assertObject } from '@/lib/api/api-validators';
import { decodeJsonText, reading, requested, type ReadFailure } from '@/lib/api/meetcal-api';
import { accessPassGeneration, isPremiumCall } from '@/lib/api/premium-queries';
import { promised } from '@/lib/effects';

type ConditionalAnswer =
  | { status: 'full'; body: unknown; etag: string | null }
  | { status: 'unchanged'; etag: string | null };

export function readConditional(value: unknown, path: string): ConditionalAnswer {
  assertObject(value, path);
  const etag = typeof value.etag === 'string' ? value.etag : null;
  if (value.json === undefined) return { status: 'unchanged', etag };
  return { status: 'full', body: decodeJsonText(value, path), etag };
}

const validatorCache = new ValidatorCache(HTTP_VALIDATOR_CACHE_LIMIT);
const revalidationsInFlight = new Map<string, Promise<Result.Result<ReadOutcome<unknown>, ReadFailure>>>();

let revalidationsStarted = 0;

export function clearHttpValidatorCache(): void {
  validatorCache.clear();
  revalidationsInFlight.clear();
}

function stableKey(fn: string, args: Record<string, unknown>): string {
  const sorted = Object.keys(args)
    .filter((key) => args[key] !== undefined)
    .sort()
    .map((key) => [key, args[key]]);
  return `${fn}:${JSON.stringify(sorted)}`;
}

export type TaggedAnswer<T> = { status: 'fresh'; value: T; tag: string | null } | { status: 'unchanged'; tag: string };

type SharedAnswer = { status: 'fresh'; body: unknown; tag: string | null } | { status: 'unchanged'; tag: string };

type ReadOutcome<T> = { answer: TaggedAnswer<T>; shared: SharedAnswer };

type RevalidateOptions = {
  keyArgs?: Record<string, unknown>;
  knownTag?: string | null;
  joinScope?: number;
};

export const revalidated = <T>(
  path: string,
  fn: string,
  args: Record<string, unknown>,
  validate: (json: unknown) => T,
  { keyArgs = args, knownTag = null, joinScope = 0 }: RevalidateOptions = {},
): Effect.Effect<TaggedAnswer<T>, ReadFailure> =>
  Effect.suspend(() => {
    const scope = isPremiumCall(fn, args) ? `${accessPassGeneration()}:` : '';
    const key = scope + stableKey(fn, keyArgs);
    const flightKey = `${joinScope}:${key}\u0000${knownTag ?? ''}`;
    const joined = revalidationsInFlight.get(flightKey);
    if (joined) return Effect.promise(() => joined).pipe(Effect.flatMap(Effect.fromResult), Effect.flatMap(({ shared }) => validatedShare(shared, validate)));
    const run = Effect.runPromise(Effect.result(revalidateOnce(key, path, fn, args, validate, knownTag))).finally(() => {
      revalidationsInFlight.delete(flightKey);
    });
    revalidationsInFlight.set(flightKey, run);
    return Effect.promise(() => run).pipe(
      Effect.flatMap(Effect.fromResult),
      Effect.map(({ answer }) => answer),
    );
  });

export function revalidateTagged<T>(...asked: Parameters<typeof revalidated<T>>): Promise<TaggedAnswer<T>> {
  return promised(revalidated(...asked));
}

function validatedShare<T>(shared: SharedAnswer, validate: (json: unknown) => T): Effect.Effect<TaggedAnswer<T>, ReadFailure> {
  if (shared.status === 'unchanged') return Effect.succeed(shared);
  return reading(() => ({ status: 'fresh', value: validate(shared.body), tag: shared.tag }));
}

function answered<T>(body: unknown, value: T, tag: string | null, knownTag: string | null): ReadOutcome<T> {
  if (knownTag !== null && tag === knownTag) {
    const unchanged = { status: 'unchanged', tag: knownTag } as const;
    return { answer: unchanged, shared: unchanged };
  }
  return { answer: { status: 'fresh', value, tag }, shared: { status: 'fresh', body, tag } };
}

const revalidateOnce = Effect.fnUntraced(function* <T>(
  key: string,
  path: string,
  fn: string,
  args: Record<string, unknown>,
  validate: (json: unknown) => T,
  knownTag: string | null,
) {
  revalidationsStarted += 1;
  const started = revalidationsStarted;
  const held = validatorCache.get(key);
  const asked = (ifNoneMatch: string | undefined) =>
    requested({ path, fn, kind: 'query', args: { ...args, ifNoneMatch }, conditional: true }).pipe(
      Effect.flatMap((body) => reading(() => readConditional(body, path))),
    );
  const answeredWith = ({ decoded, etag }: ValidatorEntry) => reading(() => answered(decoded, validate(decoded), etag, knownTag));
  let answer = yield* asked(held?.etag ?? knownTag ?? undefined);

  if (answer.status === 'unchanged') {
    if (held && answer.etag === held.etag) {
      const current = validatorCache.get(key);
      if (current && current !== held) return yield* answeredWith(current);
      if (current === held) validatorCache.set(key, { ...held, started });
      return yield* answeredWith(held);
    }
    if (!held && knownTag !== null && answer.etag === knownTag) {
      const unchanged = { status: 'unchanged', tag: knownTag } as const;
      return { answer: unchanged, shared: unchanged };
    }
    validatorCache.delete(key);
    answer = yield* asked(undefined);
  }

  const { body, etag } = yield* reading(() => fullAnswer(answer, path));
  const value = yield* reading(() => validate(body));
  const current = validatorCache.get(key);
  if (current && (current.started ?? 0) > started) return yield* answeredWith(current);
  const tag = usableEtag(etag);
  if (tag) {
    validatorCache.set(key, { etag: tag, decoded: body, started });
  } else {
    validatorCache.delete(key);
  }
  return answered(body, value, tag, knownTag);
});

function fullAnswer(answer: ConditionalAnswer, path: string): Extract<ConditionalAnswer, { status: 'full' }> {
  if (answer.status === 'unchanged') throw new Error(`${path} answered without a body`);
  return answer;
}

export function freshValue<T>(answer: TaggedAnswer<T>, path: string): T {
  if (answer.status === 'unchanged') throw new Error(`${path} answered unchanged to a read that held no tag`);
  return answer.value;
}

export function copiedList(answer: TaggedAnswer<readonly string[]>): TaggedAnswer<string[]> {
  return answer.status === 'fresh' ? { ...answer, value: [...answer.value] } : answer;
}

export async function getRevalidated<T>(
  path: string,
  fn: string,
  args: Record<string, unknown>,
  validate: (json: unknown) => T,
  keyArgs: Record<string, unknown> = args,
  joinScope = 0,
): Promise<T> {
  return freshValue(await revalidateTagged(path, fn, args, validate, { keyArgs, joinScope }), path);
}
