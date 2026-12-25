'use node';

import { fileFormat, type FileFormat } from './fileFormat';
import { createHash } from 'node:crypto';
import type { Sheet } from '../../lib/xlsx';
import { fetchBytes, HttpStatusError, SLOW_SITE_TIMEOUT_MS } from './http';

const HTML_PROBE_BYTES = 96 * 1024;

const REPLACEMENTS = new Map([
  [
    'https://drive.google.com/uc?export=download&id=1mlN-Y_d-6P6cuGClzc75ticR_Om_25FM',
    'https://dfc25e69-2758-4ddc-9214-ddd525cc4587.filesusr.com/ugd/eb4e67_0062eece8de34e4292864bd04e2b688e.pdf',
  ],
  ['https://fedhaltero.qc.ca/gestion/telechargements/docs_fede/Resultats_Hommes.pdf', 'https://weightliftingcanada.ca/wp-content/uploads/2023/05/2023-CSC-FINAL-RESULTS.pdf'],
  [
    'http://cdnmastersweightlifting.org/wp-content/uploads/2018/06/Results-Women-Canadian-Gaspe-2018-06-17.pdf',
    'https://www.onweightlifting.ca/_files/ugd/3b5e14_c41cde475cc04eabb1d96c7ebea87046.pdf',
  ],
  [
    'http://cdnmastersweightlifting.org/wp-content/uploads/2018/06/Results-Men-Canadian-Gaspe-2018-06-17.pdf',
    'https://www.onweightlifting.ca/_files/ugd/3b5e14_c41cde475cc04eabb1d96c7ebea87046.pdf',
  ],
  [
    'https://cdnmastersweightlifting.org/wp-content/uploads/2019/05/Cdn-Masters-Results-compressed.pdf',
    'https://wchm.ca/wp-content/uploads/2026/07/2019.Canadian-Masters-Weightlifting-Championships.revisedMay6.pdf',
  ],
  ['https://drive.google.com/uc?export=download&id=1wDMiXsjjh_OXgPocPfaebqYmJyy2s5XP', 'https://weightliftingcanada.ca/wp-content/uploads/2023/09/Results-Package.pdf'],
]);

const PUBLIC_COPIES = new Map([
  [
    'http://www.fedhaltero.qc.ca/wp-content/uploads/2018/01/CCJR_2018_Resultats.pdf',
    {
      official: 'https://weightliftingcanada.ca/wp-content/uploads/2021/02/CCJR_2018_Resultats.pdf',
      snapshot: 'https://web.archive.org/web/20200920134220id_/https://www.fedhaltero.qc.ca/wp-content/uploads/2018/01/CCJR_2018_Resultats.pdf',
      sha256: '5b06ae9e144ddc085de6e6b89efa3fe9681ab55a06fb14ceeb0be79e84997403',
    },
  ],
  [
    'http://www.halterophiliecanada.ca/wp-content/uploads/2018/05/CCSR_2018_Resultats.pdf',
    {
      official: 'https://www.onweightlifting.ca/_files/ugd/3b5e14_b5a94bb6753649ccac85f541c5611695.pdf',
      snapshot: 'https://web.archive.org/web/20190917130738id_/http://www.halterophiliecanada.ca/wp-content/uploads/2018/05/CCSR_2018_Resultats.pdf',
      sha256: '2345d8eda2415b6a882d504826026c0b7785b95606b267cf407e0096c848257b',
    },
  ],
  [
    'http://www.fedhaltero.qc.ca/wp-content/uploads/2019/05/CCSR_2019_6essais.pdf',
    {
      official: 'https://www.onweightlifting.ca/_files/ugd/3b5e14_d1f0034846264d21aa2ff1fdf54bd794.pdf',
      snapshot: 'https://web.archive.org/web/20190921232355id_/https://www.fedhaltero.qc.ca/wp-content/uploads/2019/05/CCSR_2019_6essais.pdf',
      sha256: '125acbd363ae8cc1c3f0884961fe0c84cd4c2d7db970bcbd5dca776ad02918d4',
    },
  ],
]);

type Download = { bytes: Uint8Array; format: FileFormat; contentHash: string } | { unavailable: string };

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export function workbookHash(url: string, sheets: readonly Sheet[], byteHash: string): string {
  if (!url.startsWith('https://docs.google.com/spreadsheets/')) return byteHash;
  const hash = createHash('sha256');
  for (const sheet of sheets) {
    hash.update(JSON.stringify(sheet.name)).update('\n');
    for (const row of sheet.rows) hash.update(JSON.stringify(row)).update('\n');
  }
  return hash.digest('hex');
}

const googleDocument = (host: string) => host === 'drive.google.com' || host === 'docs.google.com';

function unavailablePage(url: URL, bytes: Uint8Array): string | null {
  const html = new TextDecoder().decode(bytes.subarray(0, HTML_PROBE_BYTES));
  if (!/<(?:!doctype html|html)\b/i.test(html)) return null;
  if (
    googleDocument(url.hostname) &&
    /<title>[^<]*sign[- ]in|accounts\.google\.com\/(?:v3\/)?(?:signin|ServiceLogin)|<base href="https:\/\/accounts\.google\.com/i.test(html)
  ) {
    return 'Google Drive requires sign-in';
  }
  if (url.hostname === 'drive.google.com' && /<title>Google Drive - Virus scan warning/i.test(html)) return 'Google Drive requires a manual download confirmation';
  if (/^(?:www\.)?fedhaltero\.qc\.ca$/.test(url.hostname) && /<title>\s*Fédération d[’']haltérophilie du Québec\s*<\/title>/i.test(html)) {
    return 'retired Québec link returns the homepage';
  }
  return null;
}

async function download(url: string): Promise<Download> {
  const target = new URL(url);
  let bytes: Uint8Array;
  try {
    bytes = await fetchBytes(url, { timeoutMs: SLOW_SITE_TIMEOUT_MS });
  } catch (error) {
    if (error instanceof HttpStatusError) {
      if (error.status === 410 || (error.status === 404 && (googleDocument(target.hostname) || [...PUBLIC_COPIES.values()].some((copy) => copy.official === url))))
        return { unavailable: `document unavailable (HTTP ${error.status})` };
      if (error.status === 403 && target.hostname === 'cdnmastersweightlifting.org' && /^\/wp-content\/uploads\/201[89]\//.test(target.pathname)) {
        return { unavailable: 'retired Masters archive blocks downloads (HTTP 403)' };
      }
    }
    throw error;
  }
  const format = fileFormat(bytes);
  if (format) return { bytes, format, contentHash: digest(bytes) };
  const unavailable = unavailablePage(target, bytes);
  if (unavailable) return { unavailable };
  throw new Error(`not a PDF or workbook (${bytes.length} bytes)`);
}

export async function downloadWchFile(url: string): Promise<Download> {
  const copy = PUBLIC_COPIES.get(url);
  if (!copy) return await download(REPLACEMENTS.get(url) ?? url);
  const live = await download(copy.official);
  if (!('unavailable' in live)) return live;
  const saved = await download(copy.snapshot);
  if ('unavailable' in saved) return saved;
  if (saved.format !== 'pdf' || saved.contentHash !== copy.sha256) throw new Error('archived PDF differs from the verified public copy');
  return saved;
}
