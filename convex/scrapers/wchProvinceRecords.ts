'use node';

import { regionalRecordsAction } from './lib/regionalRecords';
import type { WsoRecord } from './lib/recordClass';
import { typedKeys } from '../lib/json';
import { BC_RECORDS_URL, NOVA_SCOTIA_RECORDS } from '../lib/wch';
import { RECORD_PROVINCES } from '../lib/wsoSources';
import { pdfRunLines } from './lib/pdf';
import { fetchTextRetrying } from './lib/transientFetch';
import { downloadWchFile } from './lib/wchDownload';
import { readWorkbook } from './lib/xlsxRead';
import { parseMbRecords, parseOnRecords, parseQcRecords } from './parse/provinces/pdfs';
import { parseQcMasters, parseSkRecords } from './parse/provinces/sheets';
import { PROVINCE_PAGES, mbRecordLinks, nsRecordsCsv, onRecordLink, qcRecordLinks, skRecordLinks } from './parse/provinces/sources';
import { parseBcRecords, parseNsRecords } from './parse/provinces/tables';

async function bytes(url: string, format: 'pdf' | 'xlsx') {
  const response = await downloadWchFile(url);
  if ('unavailable' in response) throw new Error(response.unavailable);
  if (response.format !== format) throw new Error(`expected a ${format} provincial record file`);
  return response.bytes;
}

const pdf = async (url: string) => await pdfRunLines(await bytes(url, 'pdf'), { asDisplayed: true });
const sheets = async (url: string) => readWorkbook(await bytes(url, 'xlsx'));
const page = (source: keyof typeof PROVINCE_PAGES) => fetchTextRetrying(PROVINCE_PAGES[source]);

async function ontario() {
  return parseOnRecords(await pdf(onRecordLink(await page('ON'))));
}

async function novaScotia() {
  const link = nsRecordsCsv(await fetchTextRetrying(NOVA_SCOTIA_RECORDS));
  return parseNsRecords(await fetchTextRetrying(link));
}

async function quebec() {
  const links = qcRecordLinks(await page('QC'));
  const [men, women, masters] = await Promise.all([pdf(links.men), pdf(links.women), sheets(links.masters)]);
  return [...parseQcRecords(men, 'Men'), ...parseQcRecords(women, 'Women'), ...parseQcMasters(masters)];
}

async function manitoba() {
  const links = mbRecordLinks(...(await Promise.all([page('MB'), page('MB_MASTERS')])));
  const [men, women, masters] = await Promise.all([pdf(links.men), pdf(links.women), pdf(links.masters)]);
  return [...parseMbRecords(men, 'Men'), ...parseMbRecords(women, 'Women'), ...parseMbRecords(masters, 'Masters')];
}

async function saskatchewan() {
  const links = skRecordLinks(await page('SK'));
  const [men, women, masters] = await Promise.all([sheets(links.men), sheets(links.women), sheets(links.masters)]);
  return [...parseSkRecords(men, 'Men'), ...parseSkRecords(women, 'Women'), ...parseSkRecords(masters, 'Masters')];
}

const scrapers: Record<keyof typeof RECORD_PROVINCES, () => Promise<WsoRecord[]>> = {
  BC: async () => parseBcRecords(await fetchTextRetrying(BC_RECORDS_URL)),
  MB: manitoba,
  NS: novaScotia,
  ON: ontario,
  QC: quebec,
  SK: saskatchewan,
};

export const PROVINCE_SOURCES = typedKeys(RECORD_PROVINCES).map((code) => ({ wso: RECORD_PROVINCES[code], scrape: scrapers[code] }));

export const run = regionalRecordsAction(PROVINCE_SOURCES, 'Canadian province');
