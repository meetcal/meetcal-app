'use node';

import * as Effect from 'effect/Effect';
import { regionalRecordsAction, type RegionScrape } from './lib/regionalRecords';
import { HOME_NATIONS } from '../lib/wsoSources';
import { fetchBytes, fetchJson, fetchPdf, fetchText, requested } from './lib/http';
import { pdfLines } from './lib/pdf';
import { decoding, parsing } from './lib/sourceError';
import { readLegacyWorkbook } from './lib/wchLegacyWorkbook';
import { readWorkbook } from './lib/xlsxRead';
import { parseNorthernIrelandRecords, parseScottishRecords, parseWelshRecords } from './parse/homeNationRecords';
import { NI_RECORDS, northernIrelandRecordLink, SCOTTISH_RECORDS, scottishRecordLinks, WELSH_RECORDS, welshRecordLinks } from './parse/homeNationSources';

const pageText = (url: string) => requested((signal) => fetchText(url, { signal }));

const sheets = Effect.fnUntraced(function* (url: string) {
  const bytes = yield* requested((signal) => fetchBytes(url, { signal }));
  return yield* parsing(() => (new URL(url).pathname.toLowerCase().endsWith('.xls') ? readLegacyWorkbook(bytes) : readWorkbook(bytes)));
});

const MAX_DOWNLOADS = 2;

const everyLink = <L>(links: readonly L[], read: (link: L) => RegionScrape): RegionScrape =>
  Effect.forEach(links, read, { concurrency: MAX_DOWNLOADS }).pipe(Effect.map((parts) => parts.flat()));

const scotland = Effect.gen(function* () {
  const html = yield* pageText(SCOTTISH_RECORDS);
  const links = yield* parsing(() => scottishRecordLinks(html));
  return yield* everyLink(links, ({ url, gender, masters }) => sheets(url).pipe(Effect.flatMap((book) => parsing(() => parseScottishRecords(book, gender, masters)))));
});

const wales = Effect.gen(function* () {
  const html = yield* pageText(WELSH_RECORDS);
  const links = yield* parsing(() => welshRecordLinks(html));
  return yield* everyLink(links, (link) =>
    requested((signal) => fetchPdf(link.url, { signal })).pipe(
      Effect.flatMap((bytes) => decoding(() => pdfLines(bytes, { asDisplayed: true }))),
      Effect.flatMap((pages) => parsing(() => parseWelshRecords(pages.flat(), link))),
    ),
  );
});

const northernIreland = Effect.gen(function* () {
  const page = yield* requested((signal) => fetchJson(NI_RECORDS, { signal }));
  const book = yield* sheets(yield* parsing(() => northernIrelandRecordLink(page)));
  return yield* parsing(() => parseNorthernIrelandRecords(book));
});

const scrapers: Record<(typeof HOME_NATIONS)[number], RegionScrape> = { Scotland: scotland, Wales: wales, 'Northern Ireland': northernIreland };

export const BRITISH_SOURCES = HOME_NATIONS.map((wso) => ({ wso, scrape: scrapers[wso] }));
export const run = regionalRecordsAction(BRITISH_SOURCES, 'British home nation');
