import { parseArgs } from 'node:util';
import * as Effect from 'effect/Effect';

import { OLD_FORMATS } from '../../src/lib/old-formats';
import { dryRunGh, runGh } from '../effects/gh';
import { runScript } from '../effects/run-script';
import { attempt } from '../effects/script-error';
import { expiredFormats, fileExpiredFormatIssues } from './expired';

const main = Effect.gen(function* () {
  const { values } = yield* attempt(() =>
    parseArgs({ args: process.argv.slice(2), options: { 'dry-run': { type: 'boolean', default: false } } }),
  );
  const today = new Date().toISOString().slice(0, 10);
  const expired = expiredFormats(OLD_FORMATS, today);
  const filed = yield* fileExpiredFormatIssues(expired, values['dry-run'] ? dryRunGh((line) => console.log(line)) : runGh);
  console.log(`[old-formats] ${expired.length} past their date on ${today}; opened ${filed.length} issues${filed.length ? `: ${filed.join(', ')}` : ''}`);
  return 0;
});

void runScript(main, '[old-formats] ');
