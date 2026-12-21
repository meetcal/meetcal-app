'use node';

import { v } from 'convex/values';
import { internalAction } from '../_generated/server';
import { typedKeys } from '../lib/json';
import { classKey } from '../lib/normalize';
import { BC_RECORDS_URL, NOVA_SCOTIA_RECORDS } from '../lib/wch';
import { RECORD_PROVINCES } from '../lib/wsoSources';
import { runBudget } from './lib/budget';
import { pdfRunLines } from './lib/pdf';
import { fetchTextRetrying } from './lib/transientFetch';
import { downloadWchFile } from './lib/wchDownload';
import { readWorkbook } from './lib/xlsxRead';
import { parseMbRecords, parseOnRecords, parseQcRecords } from './parse/provinces/pdfs';
import { parseQcMasters, parseSkRecords } from './parse/provinces/sheets';
import { PROVINCE_PAGES, mbRecordLinks, nsRecordsCsv, onRecordLink, qcRecordLinks, skRecordLinks } from './parse/provinces/sources';
import { parseBcRecords, parseNsRecords } from './parse/provinces/tables';
import type { WsoRecord } from './parse/wso/common';
import { replaceWso, syncWsoSources, type WsoResult, type WsoSource } from './wsoRecords';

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

function province(code: keyof typeof RECORD_PROVINCES): WsoSource {
  const wso = RECORD_PROVINCES[code];
  return {
    wso,
    scrape: async () => {
      const records = await scrapers[code]();
      if (records.some((row) => row.wso !== wso) || new Set(records.map(classKey)).size !== records.length) throw new Error(`mixed provinces or duplicate ${wso} record classes`);
      return records;
    },
  };
}

export const PROVINCE_SOURCES = typedKeys(RECORD_PROVINCES).map(province);

export const run = internalAction({
  args: { dryRun: v.optional(v.boolean()), only: v.optional(v.array(v.string())) },
  handler: async (ctx, { dryRun, only }): Promise<WsoResult[]> => {
    const selected = PROVINCE_SOURCES.filter((source) => !only || only.includes(source.wso));
    if (!selected.length || (only && selected.length !== new Set(only).size)) throw new Error('expected a supported Canadian province name');
    return await syncWsoSources(selected, { budget: runBudget(), dryRun: dryRun ?? false, store: (wso, records) => replaceWso(ctx, wso, records, false) });
  },
});
