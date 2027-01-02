'use node';

import * as Effect from 'effect/Effect';
import { regionalRecordsAction, type RegionScrape } from './lib/regionalRecords';
import { typedKeys } from '../lib/json';
import { BC_RECORDS_URL, NOVA_SCOTIA_RECORDS } from '../lib/wch';
import { RECORD_PROVINCES } from '../lib/wsoSources';
import { pdfRunLines } from './lib/pdf';
import { botChallengeOf } from './lib/botChallenge';
import { requestedText } from './lib/http';
import { decoding, parsing, SourceUnreadable } from './lib/sourceError';
import { downloadWchFile } from './lib/wchDownload';
import { readWorkbook } from './lib/xlsxRead';
import { parseMbRecords, parseOnRecords, parseQcRecords } from './parse/provinces/pdfs';
import { parseQcMasters, parseSkRecords } from './parse/provinces/sheets';
import { PROVINCE_PAGES, mbRecordLinks, nsRecordsCsv, onRecordLink, qcRecordLinks, skRecordLinks } from './parse/provinces/sources';
import { parseBcRecords, parseNsRecords } from './parse/provinces/tables';

const bytes = Effect.fnUntraced(function* (url: string, format: 'pdf' | 'xlsx') {
  const file = yield* downloadWchFile(url);
  if ('unavailable' in file) return yield* new SourceUnreadable({ message: file.unavailable });
  if (file.format !== format) return yield* new SourceUnreadable({ message: `expected a ${format} provincial record file` });
  return file.bytes;
});

const pdf = (url: string) => bytes(url, 'pdf').pipe(Effect.flatMap((file) => decoding(() => pdfRunLines(file, { asDisplayed: true }))));
const sheets = (url: string) => bytes(url, 'xlsx').pipe(Effect.flatMap((file) => parsing(() => readWorkbook(file))));
const page = (source: keyof typeof PROVINCE_PAGES) => requestedText(PROVINCE_PAGES[source]);

const AT_ONCE = { concurrency: 'unbounded' } as const;

const britishColumbia = requestedText(BC_RECORDS_URL).pipe(Effect.flatMap((html) => parsing(() => parseBcRecords(html))));

const ontario = Effect.gen(function* () {
  const html = yield* page('ON');
  const pages = yield* pdf(yield* parsing(() => onRecordLink(html)));
  return yield* parsing(() => parseOnRecords(pages));
});

const novaScotia = Effect.gen(function* () {
  const html = yield* requestedText(NOVA_SCOTIA_RECORDS);
  const csvUrl = yield* parsing(() => nsRecordsCsv(html));
  const challenge = botChallengeOf(html);
  if (challenge) console.warn(`wso records (Nova Scotia): the site answered with a ${challenge} bot challenge; reading the known sheet ${csvUrl}`);
  const csv = yield* requestedText(csvUrl);
  return yield* parsing(() => parseNsRecords(csv));
});

const quebec = Effect.gen(function* () {
  const html = yield* page('QC');
  const links = yield* parsing(() => qcRecordLinks(html));
  const [men, women, masters] = yield* Effect.all([pdf(links.men), pdf(links.women), sheets(links.masters)], AT_ONCE);
  return yield* parsing(() => [...parseQcRecords(men, 'Men'), ...parseQcRecords(women, 'Women'), ...parseQcMasters(masters)]);
});

const manitoba = Effect.gen(function* () {
  const [records, mastersRecords] = yield* Effect.all([page('MB'), page('MB_MASTERS')], AT_ONCE);
  const links = yield* parsing(() => mbRecordLinks(records, mastersRecords));
  const [men, women, masters] = yield* Effect.all([pdf(links.men), pdf(links.women), pdf(links.masters)], AT_ONCE);
  return yield* parsing(() => [...parseMbRecords(men, 'Men'), ...parseMbRecords(women, 'Women'), ...parseMbRecords(masters, 'Masters')]);
});

const saskatchewan = Effect.gen(function* () {
  const html = yield* page('SK');
  const links = yield* parsing(() => skRecordLinks(html));
  const [men, women, masters] = yield* Effect.all([sheets(links.men), sheets(links.women), sheets(links.masters)], AT_ONCE);
  return yield* parsing(() => [...parseSkRecords(men, 'Men'), ...parseSkRecords(women, 'Women'), ...parseSkRecords(masters, 'Masters')]);
});

const scrapers: Record<keyof typeof RECORD_PROVINCES, RegionScrape> = {
  BC: britishColumbia,
  MB: manitoba,
  NS: novaScotia,
  ON: ontario,
  QC: quebec,
  SK: saskatchewan,
};

export const PROVINCE_SOURCES = typedKeys(RECORD_PROVINCES).map((code) => ({ wso: RECORD_PROVINCES[code], scrape: scrapers[code] }));

export const run = regionalRecordsAction(PROVINCE_SOURCES, 'Canadian province');
