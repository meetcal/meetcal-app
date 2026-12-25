'use node';

import { regionalRecordsAction, type WsoSource } from './lib/regionalRecords';
import { mapLimited } from '../lib/concurrency';
import { HOME_NATIONS } from '../lib/wsoSources';
import { fetchBytes, withRetries } from './lib/http';
import { pdfLines } from './lib/pdf';
import { fetchJsonRetrying, fetchPdfRetrying, fetchTextRetrying, TRANSIENT_RETRY } from './lib/transientFetch';
import { readLegacyWorkbook } from './lib/wchLegacyWorkbook';
import { readWorkbook } from './lib/xlsxRead';
import { parseNorthernIrelandRecords, parseScottishRecords, parseWelshRecords } from './parse/homeNationRecords';
import { NI_RECORDS, northernIrelandRecordLink, SCOTTISH_RECORDS, scottishRecordLinks, WELSH_RECORDS, welshRecordLinks } from './parse/homeNationSources';

async function sheets(url: string) {
  const bytes = await withRetries(() => fetchBytes(url), TRANSIENT_RETRY);
  return new URL(url).pathname.toLowerCase().endsWith('.xls') ? readLegacyWorkbook(bytes) : readWorkbook(bytes);
}

const MAX_DOWNLOADS = 2;
const scrapers: Record<(typeof HOME_NATIONS)[number], WsoSource['scrape']> = {
  Scotland: async () => {
    const links = scottishRecordLinks(await fetchTextRetrying(SCOTTISH_RECORDS));
    return (await mapLimited(links, MAX_DOWNLOADS, async ({ url, gender, masters }) => parseScottishRecords(await sheets(url), gender, masters))).flat();
  },
  Wales: async () => {
    const links = welshRecordLinks(await fetchTextRetrying(WELSH_RECORDS));
    return (
      await mapLimited(links, MAX_DOWNLOADS, async (link) => {
        const lines = await pdfLines(await fetchPdfRetrying(link.url), { asDisplayed: true });
        return parseWelshRecords(lines.flat(), link);
      })
    ).flat();
  },
  'Northern Ireland': async () => parseNorthernIrelandRecords(await sheets(northernIrelandRecordLink(await fetchJsonRetrying(NI_RECORDS)))),
};

export const BRITISH_SOURCES = HOME_NATIONS.map((wso) => ({ wso, scrape: scrapers[wso] }));
export const run = regionalRecordsAction(BRITISH_SOURCES, 'British home nation');
