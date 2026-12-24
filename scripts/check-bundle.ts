import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import * as Effect from 'effect/Effect';

import { bundleProblems, IOS_BUNDLE_BUDGET, iosBundlePathOfMetadata, sourcesOfSourceMap } from './bundle/budget';
import { runCommand } from './effects/child-process';
import { runScript } from './effects/run-script';
import { attempt, ScriptError, UsageError } from './effects/script-error';
import { temporaryDirectory } from './effects/temporary-directory';

const USAGE = 'Usage: bun scripts/check-bundle.ts [--from <expo export directory>]';

const exportIos = Effect.fnUntraced(function* (outputDir: string) {
  const status = yield* runCommand(
    'bunx',
    ['expo', 'export', '--platform', 'ios', '--source-maps', '--output-dir', outputDir],
    { stdio: 'inherit' },
    ['SIGINT', 'SIGTERM'],
  );
  if (status !== 0) return yield* new ScriptError({ message: `expo export exited with ${status}` });
});

const checkExport = Effect.fnUntraced(function* (outputDir: string) {
  const metadata = yield* attempt(() => readFileSync(join(outputDir, 'metadata.json'), 'utf8'));
  const bundlePath = join(outputDir, yield* iosBundlePathOfMetadata(metadata));
  const bytes = yield* attempt(() => statSync(bundlePath).size);
  const sources = yield* sourcesOfSourceMap(yield* attempt(() => readFileSync(`${bundlePath}.map`, 'utf8')));
  console.log(`[bundle] iOS Hermes bundle: ${bytes} bytes (budget ${IOS_BUNDLE_BUDGET.maxBytes}), ${sources.length} source files`);
  const problems = bundleProblems({ bytes, sources }, IOS_BUNDLE_BUDGET);
  for (const problem of problems) console.error(`[bundle] ${problem}`);
  if (problems.length > 0) return 1;
  console.log('[bundle] Within budget, and no banned package is bundled');
  return 0;
});

const exportAndCheck = Effect.gen(function* () {
  const outputDir = yield* temporaryDirectory('meetcal-ios-export-');
  yield* exportIos(outputDir);
  return yield* checkExport(outputDir);
}).pipe(Effect.scoped);

const main = Effect.gen(function* () {
  const [flag, given, ...rest] = process.argv.slice(2);
  if (flag === undefined) return yield* exportAndCheck;
  if (flag !== '--from' || given === undefined || rest.length > 0) return yield* new UsageError({ message: USAGE });
  return yield* checkExport(given);
});

void runScript(main, '[bundle] ');
