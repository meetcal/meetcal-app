import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { attempt, UsageError } from '../effects/script-error';
import { hashOfFolder } from './content-hash';

const CASES_DIRECTORY = resolve(__dirname, 'cases');

const pattern = Schema.optionalKey(Schema.String);
const describesTheRealFailure = Schema.optionalKey(Schema.Boolean);

const Check = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('command'), id: Schema.String, realFailure: describesTheRealFailure, run: Schema.String }),
  Schema.Struct({ kind: Schema.Literal('calls'), id: Schema.String, realFailure: describesTheRealFailure, includes: pattern, excludes: pattern }),
  Schema.Struct({ kind: Schema.Literal('answer'), id: Schema.String, realFailure: describesTheRealFailure, includes: pattern, excludes: pattern }),
  Schema.Struct({
    kind: Schema.Literal('added-lines'),
    id: Schema.String,
    realFailure: describesTheRealFailure,
    paths: pattern,
    includes: pattern,
    excludes: pattern,
  }),
  Schema.Struct({ kind: Schema.Literal('judge'), id: Schema.String, realFailure: describesTheRealFailure, question: Schema.String }),
]);

const CaseFile = Schema.Struct({
  title: Schema.String,
  failureClass: Schema.String,
  seenIn: Schema.Array(Schema.String),
  heldOut: Schema.optionalKey(Schema.Boolean),
  base: Schema.optionalKey(Schema.String),
  timeoutMinutes: Schema.optionalKey(Schema.Finite),
  checks: Schema.Array(Check),
});

export type CaseCheck = typeof Check.Type;
export type EvalCase = typeof CaseFile.Type & { id: string; directory: string; prompt: string; version: string };

const decodeCaseFile = Schema.decodeUnknownEffect(Schema.fromJsonString(CaseFile));

export const allCaseIds = (): string[] =>
  readdirSync(CASES_DIRECTORY, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(CASES_DIRECTORY, entry.name, 'case.json')))
    .map((entry) => entry.name)
    .sort();

export const readCase = Effect.fnUntraced(function* (id: string) {
  const directory = join(CASES_DIRECTORY, id);
  if (!existsSync(join(directory, 'case.json'))) {
    return yield* new UsageError({ message: `No case named ${id}. Cases: ${allCaseIds().join(', ')}` });
  }
  const version = yield* attempt(() => hashOfFolder(directory));
  const file = yield* decodeCaseFile(yield* attempt(() => readFileSync(join(directory, 'case.json'), 'utf8')));
  const prompt = yield* attempt(() => readFileSync(join(directory, 'prompt.md'), 'utf8').trim());
  const evalCase: EvalCase = { ...file, id, directory, prompt, version };
  return evalCase;
});
