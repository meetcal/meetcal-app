import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import type * as mupdf from 'mupdf';
import { errorMessage } from '../convex/lib/errors';
import { ambiguousResults, refusedResults, resultBatches } from '../convex/lib/results';
import { checkUsamwRows, parseUsamwRows, type PdfWord, type UsamwCheck, type UsamwResult } from '../convex/scrapers/parse/usamwResults';
import { pdfDocument, pdfResource } from './effects/pdf';
import { runScript } from './effects/run-script';
import { attempt, UsageError } from './effects/script-error';

const DOWNLOAD_TIMEOUT_MS = 45_000;
const INGEST_BATCH_ROWS = 150;

class PdfDownloadError extends Data.TaggedError('PdfDownloadError')<{ message: string; cause?: unknown }> {}
class ResultsRefused extends Data.TaggedError('ResultsRefused')<{ message: string }> {}
class IngestError extends Data.TaggedError('IngestError')<{ message: string }> {}

const IngestCounts = Schema.Struct({ inserted: Schema.Finite, updated: Schema.Finite, unchanged: Schema.Finite, ambiguous: Schema.Finite, refused: Schema.Finite });
const decodeIngestCounts = Schema.decodeUnknownEffect(Schema.fromJsonString(IngestCounts));

function driveFileId(url: string): string | null {
  return /\/file\/d\/([a-zA-Z0-9_-]+)/.exec(url)?.[1] ?? new URL(url).searchParams.get('id');
}

const download = (url: string) =>
  Effect.tryPromise({
    try: async (signal) => {
      const response = await fetch(url, { signal });
      return {
        ok: response.ok,
        status: response.status,
        isHtml: (response.headers.get('content-type') ?? '').includes('text/html'),
        bytes: new Uint8Array(await response.arrayBuffer()),
      };
    },
    catch: (cause) => new PdfDownloadError({ message: `GET ${url} failed: ${errorMessage(cause)}`, cause }),
  }).pipe(
    Effect.timeoutOrElse({
      duration: DOWNLOAD_TIMEOUT_MS,
      orElse: () => Effect.fail(new PdfDownloadError({ message: `GET ${url} did not finish in ${DOWNLOAD_TIMEOUT_MS / 1000}s` })),
    }),
  );

const fetchPdf = Effect.fnUntraced(function* (url: string) {
  const id = yield* attempt(() => driveFileId(url));
  const address = id ? `https://drive.google.com/uc?export=download&id=${id}` : url;
  let answer = yield* download(address);
  if (id && answer.isHtml) {
    const confirm = /confirm=([^&"']+)/.exec(new TextDecoder().decode(answer.bytes))?.[1];
    if (!confirm) return yield* new PdfDownloadError({ message: `Google Drive did not return a PDF for ${url}` });
    answer = yield* download(`${address}&confirm=${confirm}`);
  }
  if (!answer.ok) return yield* new PdfDownloadError({ message: `GET ${url} failed with ${answer.status}` });
  return answer.bytes;
});

const isRed = (color: number[] | undefined) => {
  if (!color || color.length < 3) return false;
  const [r = 0, g = 0, b = 0] = color.slice(0, 3).map((c) => (c <= 1 ? c * 255 : c));
  return r > 200 && g < 100 && b < 100;
};

type Char = { c: string; x0: number; x1: number; top: number; red: boolean };

function wordsOf(chars: Char[]): PdfWord[] {
  const byTop = [...chars].sort((a, b) => a.top - b.top);
  const lines: Char[][] = [];
  for (const char of byTop) {
    const line = lines.at(-1);
    const previous = line?.at(-1);
    if (line && previous && char.top - previous.top <= 2) line.push(char);
    else lines.push([char]);
  }
  const words: PdfWord[] = [];
  for (const line of lines) {
    let current: Char[] = [];
    const flush = () => {
      if (current.length) {
        words.push({ text: current.map((c) => c.c).join(''), x: Math.min(...current.map((c) => c.x0)), y: Math.min(...current.map((c) => c.top)), isRed: current.some((c) => c.red) });
      }
      current = [];
    };
    for (const char of line.sort((a, b) => a.x0 - b.x0)) {
      if (/^\s$/.test(char.c)) {
        flush();
        continue;
      }
      const prev = current[current.length - 1];
      if (prev && (char.x0 > prev.x1 + 2 || char.x0 < prev.x0)) flush();
      current.push(char);
    }
    flush();
  }
  return words.filter((word) => word.text.trim());
}

const pageWords = Effect.fnUntraced(function* (doc: mupdf.Document, index: number) {
  const page = yield* pdfResource(() => doc.loadPage(index));
  const text = yield* pdfResource(() => page.toStructuredText('preserve-whitespace'));
  const chars: Char[] = [];
  yield* attempt(() => text.walk({
    onChar(c, _origin, _font, _size, quad, color) {
      chars.push({ c, x0: Math.min(quad[0], quad[4]), x1: Math.max(quad[2], quad[6]), top: Math.min(quad[1], quad[3]), red: isRed(color) });
    },
  }));
  return wordsOf(chars);
}, Effect.scoped);

const pdfWords = Effect.fnUntraced(function* (bytes: Uint8Array) {
  const doc = yield* pdfDocument(bytes);
  const count = yield* attempt(() => doc.countPages());
  const pages: PdfWord[][] = [];
  for (let index = 0; index < count; index++) pages.push(yield* pageWords(doc, index));
  return pages;
}, Effect.scoped);

type ScrapeResult = Pick<UsamwCheck, 'rows' | 'rejected' | 'unread' | 'unplaced'> & { undetectedMisses: string[] };

const countsOf = ({ rows, rejected, unread }: Pick<UsamwCheck, 'rows' | 'rejected' | 'unread'>) =>
  `${rows.length} row(s) pass the checks, ${rejected.length} do not, ${unread.length} could not be read`;

const scrape = Effect.fnUntraced(function* (meet: string, date: string, urls: string[], adaptive: boolean) {
  const out: ScrapeResult = { rows: [], rejected: [], unread: [], unplaced: [], undetectedMisses: [] };
  for (const url of urls) {
    const bytes = yield* fetchPdf(url);
    const words = yield* pdfWords(bytes);
    const checked = yield* attempt(() => checkUsamwRows(parseUsamwRows(words, meet, date, adaptive)));
    console.log(`Read ${url}: ${countsOf(checked)}`);
    if (checked.missesUndetected) out.undetectedMisses.push(url);
    out.rows.push(...checked.rows);
    out.rejected.push(...checked.rejected);
    out.unread.push(...checked.unread);
    out.unplaced.push(...checked.unplaced);
  }
  return out;
});

function reportFailures({ rejected, unread, unplaced }: ScrapeResult) {
  if (unplaced.length) console.log(`${unplaced.length} lifter(s) without a place are not stored:`);
  for (const line of unplaced) console.log(`  ${line}`);
  if (rejected.length) console.error(`${rejected.length} row(s) fail the checks:`);
  for (const { name, line, problems } of rejected) console.error(`  ${name}: ${problems.join('; ')}\n    ${line}`);
  if (unread.length) console.error(`${unread.length} line(s) could not be read:`);
  for (const { line, problem } of unread) console.error(`  ${problem}\n    ${line}`);
}

type IngestOptions = { incomplete: boolean; allowShrink: boolean };

const ingestBatch = Effect.fnUntraced(function* (rows: UsamwResult[], options: IngestOptions, prod: boolean) {
  const args = ['convex', 'run', 'ingest:upsertLiftingResults', JSON.stringify({ rows, ...options }), ...(prod ? ['--prod'] : [])];
  const run = yield* attempt(() => spawnSync('bunx', args, { encoding: 'utf8' }));
  if (run.status !== 0) return yield* new IngestError({ message: `convex run failed:\n${run.stderr || run.stdout}` });
  return yield* decodeIngestCounts(run.stdout.slice(run.stdout.indexOf('{'))).pipe(
    Effect.mapError((error) => new IngestError({ message: `convex run wrote the rows but its counts were not readable: ${error.message}` })),
  );
});

const ingest = Effect.fnUntraced(function* (rows: UsamwResult[], options: IngestOptions, prod: boolean) {
  const totals = { inserted: 0, updated: 0, unchanged: 0 };
  let ambiguous = 0;
  let refused = 0;
  const batches = yield* attempt(() => resultBatches(rows, INGEST_BATCH_ROWS));
  for (const batch of batches) {
    const counts = yield* ingestBatch(batch, options, prod);
    ambiguous += counts.ambiguous;
    refused += counts.refused;
    totals.inserted += counts.inserted;
    totals.updated += counts.updated;
    totals.unchanged += counts.unchanged;
  }
  const left = [...(ambiguous ? [ambiguousResults(ambiguous)] : []), ...(refused ? [refusedResults(refused)] : [])];
  if (left.length) return yield* new IngestError({ message: `every row was sent, but ${left.join('; ')}` });
  return totals;
});

const commandLine = () =>
  parseArgs({
    options: {
      meet: { type: 'string' },
      date: { type: 'string' },
      pdf: { type: 'string', multiple: true },
      adaptive: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      'skip-invalid': { type: 'boolean', default: false },
      'allow-shrink': { type: 'boolean', default: false },
      prod: { type: 'boolean', default: false },
    },
  });

const USAGE =
  'Usage: bun scripts/usamw-results.ts --meet "Meet Name" --date YYYY-MM-DD --pdf URL [--pdf URL] [--adaptive] [--dry-run] [--skip-invalid] [--allow-shrink] [--prod]';

const refusalOf = ({ rows, rejected, unread, undetectedMisses }: ScrapeResult, skipInvalid: boolean): string | null => {
  if (undetectedMisses.length) {
    return `No attempt in ${undetectedMisses.join(', ')} reads as a miss, yet most totals disagree with the bests: the PDF marks misses some way other than red text. Nothing written.`;
  }
  if (rejected.length + unread.length && !skipInvalid) {
    return `Nothing written: fix the rows above, or pass --skip-invalid to write only the ${rows.length} that pass.`;
  }
  return null;
};

const main = Effect.gen(function* () {
  const { values } = yield* attempt(commandLine);
  const meet = values.meet?.trim();
  if (!meet || !values.date || !values.pdf?.length) return yield* new UsageError({ message: USAGE });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(values.date)) return yield* new UsageError({ message: '--date must be YYYY-MM-DD' });
  const scraped = yield* scrape(meet, values.date, values.pdf, values.adaptive ?? false);
  const { rows, rejected, unread } = scraped;
  reportFailures(scraped);
  if (!rows.length && !rejected.length) return yield* new ResultsRefused({ message: `Parsed 0 lifting result rows for ${meet}` });
  const refusal = refusalOf(scraped, values['skip-invalid'] ?? false);
  if (values['dry-run']) {
    console.log(JSON.stringify(rows, null, 1));
    console.log(`${countsOf(scraped)}; nothing written (--dry-run).`);
    if (refusal) console.error(refusal);
    return 0;
  }
  if (refusal) return yield* new ResultsRefused({ message: refusal });
  if (!rows.length) return yield* new ResultsRefused({ message: `No row of ${meet} passes the checks; nothing written` });
  const totals = yield* ingest(rows, { incomplete: rejected.length + unread.length > 0, allowShrink: values['allow-shrink'] ?? false }, values.prod ?? false);
  console.log(`USAMW results for ${meet}: ${rows.length} parsed, ${totals.inserted} inserted, ${totals.updated} updated, ${totals.unchanged} unchanged`);
  return 0;
});

void runScript(main);
