import { execFile } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';

import { attempt } from '../effects/script-error';
import { temporaryDirectory } from '../effects/temporary-directory';

const REPOSITORY_ROOT = resolve(__dirname, '..', '..');
const OXLINT_BIN = join(REPOSITORY_ROOT, 'node_modules/.bin/oxlint');
const ROOT_CONFIG = join(REPOSITORY_ROOT, 'oxlint.config.ts');
const REPOSITORY_CONFIG = `export { default } from ${JSON.stringify(ROOT_CONFIG)};\n`;
const NODE_OPTIONS_WITHOUT_TYPELESS_PACKAGE_WARNING = '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON';
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

export type LintProbe = { file: string; source: string };
export type LintFinding = { file: string; line: number; ruleId: string; message: string };

type OxlintLabel = { span?: { line?: unknown } };
type OxlintDiagnostic = { code?: unknown; message?: unknown; filename?: unknown; labels?: unknown };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const ruleIdOf = (code: unknown) => {
  const match = /^(.+)\((.+)\)$/.exec(typeof code === 'string' ? code : '');
  return match ? `${match[1]}/${match[2]}` : 'parse';
};

const lineOf = (labels: unknown) => {
  if (!Array.isArray(labels)) return 0;
  const first: unknown = labels[0];
  if (!isRecord(first)) return 0;
  const span: OxlintLabel['span'] = isRecord(first.span) ? first.span : undefined;
  return typeof span?.line === 'number' ? span.line : 0;
};

const findingOf = (diagnostic: OxlintDiagnostic): LintFinding => ({
  file: typeof diagnostic.filename === 'string' ? diagnostic.filename : '',
  line: lineOf(diagnostic.labels),
  ruleId: ruleIdOf(diagnostic.code),
  message: typeof diagnostic.message === 'string' ? diagnostic.message : '',
});

class OxlintReportUnreadable extends Data.TaggedError('OxlintReportUnreadable')<{ message: string }> {}

const diagnosticsOf = Effect.fnUntraced(function* (report: string) {
  const parsed = yield* attempt((): unknown => JSON.parse(report));
  if (!isRecord(parsed) || !Array.isArray(parsed.diagnostics)) {
    return yield* new OxlintReportUnreadable({ message: 'oxlint gave no diagnostics list' });
  }
  return parsed.diagnostics.filter(isRecord);
});

const runOxlint = (directory: string, files: readonly string[]): Effect.Effect<string, OxlintReportUnreadable> =>
  Effect.callback((resume, signal) => {
    execFile(
      OXLINT_BIN,
      ['-f', 'json', ...files],
      { cwd: directory, maxBuffer: MAX_OUTPUT_BYTES, signal, env: { ...process.env, NODE_OPTIONS: NODE_OPTIONS_WITHOUT_TYPELESS_PACKAGE_WARNING } },
      (error, stdout, stderr) => {
        if (stdout.trim().startsWith('{')) resume(Effect.succeed(stdout));
        else resume(Effect.fail(new OxlintReportUnreadable({ message: `oxlint gave no JSON report: ${stderr}${stdout}${error?.message ?? ''}` })));
      },
    );
  });

const writeProbes = (directory: string, probes: readonly LintProbe[], config: string) =>
  attempt(() => {
    writeFileSync(join(directory, 'oxlint.config.ts'), config);
    for (const { file, source } of probes) {
      mkdirSync(dirname(join(directory, file)), { recursive: true });
      writeFileSync(join(directory, file), source);
    }
  });

export const lintProbes = Effect.fnUntraced(function* (probes: readonly LintProbe[], config: string = REPOSITORY_CONFIG) {
  const directory = yield* temporaryDirectory('meetcal-oxlint-probe-');
  yield* writeProbes(directory, probes, config);
  const report = yield* runOxlint(directory, probes.map(({ file }) => file));
  return (yield* diagnosticsOf(report)).map(findingOf);
}, Effect.scoped);
