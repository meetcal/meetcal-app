import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import * as Effect from 'effect/Effect';

import { runScript } from './effects/run-script';
import { attempt, ScriptError } from './effects/script-error';
import { decodeReport } from './verify-scrapers/report';
import { reportHtml } from './verify-scrapers/viewer';

const LATEST_REPORT = join(import.meta.dirname, '../.verify-scrapers/report.json');
const LOCAL_ONLY = '127.0.0.1';
const PORT = Number(process.env.PORT ?? 4477);

const pageOf = Effect.fnUntraced(function* (file: string) {
  const text = yield* attempt(() => readFileSync(file, 'utf8')).pipe(Effect.mapError(() => new ScriptError({ message: `no report at ${file}: run bun run verify-scrapers first` })));
  const report = yield* decodeReport(text).pipe(Effect.mapError((error) => new ScriptError({ message: `${file} is not a report this version reads: ${error.message}` })));
  return reportHtml(report);
});

const serve = (file: string) =>
  Effect.callback<number, ScriptError>((resume) => {
    const server = createServer((_request, response) => {
      void Effect.runPromise(pageOf(file).pipe(Effect.match({ onSuccess: (page) => ({ status: 200, page }), onFailure: ({ message }) => ({ status: 500, page: message }) }))).then(({ status, page }) => {
        response.writeHead(status, { 'content-type': status === 200 ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8' });
        response.end(page);
      });
    });
    server.on('error', (error) => resume(Effect.fail(new ScriptError({ message: error.message, cause: error }))));
    server.listen(PORT, LOCAL_ONLY, () => console.log(`Showing ${file} at http://${LOCAL_ONLY}:${PORT} (Ctrl-C stops it)`));
  });

const main = Effect.gen(function* () {
  const file = process.argv[2] ?? LATEST_REPORT;
  yield* pageOf(file);
  return yield* serve(file);
});

void runScript(main, 'verify-scrapers: ');
