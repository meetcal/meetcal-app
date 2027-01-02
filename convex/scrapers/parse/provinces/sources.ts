import { NOVA_SCOTIA_SHEET, ON_RECORDS_URL } from '../../../lib/wch';
import { botChallengeOf } from '../../lib/botChallenge';
import { parseHtml } from '../../lib/html';
import { driveDownloadUrl, driveFileId, sheetWorkbookUrl } from '../wchListings';
import { gvizCsvFirstTab } from '../wso/common';
import { squash } from '../../../lib/normalize';

export const PROVINCE_PAGES = {
  ON: ON_RECORDS_URL,
  QC: 'https://fedhaltero.qc.ca/informations.php',
  MB: 'https://mbweightlifting.wordpress.com/competition-results/',
  MB_MASTERS: 'https://mbweightlifting.wordpress.com/wchm/',
  SK: 'https://www.saskweightlifting.com/saskatchewan-records',
};

function links(html: string, page: string) {
  const entries = parseHtml(html)
    .querySelectorAll('a[href]')
    .map((anchor) => ({
      label: squash(anchor.text || anchor.getAttribute('aria-label') || ''),
      href: anchor.getAttribute('href')?.trim() ?? '',
    }));
  return (pattern: RegExp, resolve: (href: string) => string | null) => {
    const found = new Set(
      entries.flatMap(({ label, href }) => {
        if (!href || !pattern.test(label)) return [];
        const url = resolve(href);
        return url ? [url] : [];
      }),
    );
    const [url] = found;
    if (found.size !== 1 || !url) throw new Error(`expected one current ${pattern.source} link on ${page}, found ${found.size}`);
    return url;
  };
}

function attachment(page: string, extension: 'pdf' | 'xlsx') {
  return (href: string) => {
    const url = new URL(href, page);
    if (url.origin !== new URL(page).origin || !url.pathname.toLowerCase().endsWith('.' + extension)) return null;
    return url.href;
  };
}

export function onRecordLink(html: string) {
  const page = PROVINCE_PAGES.ON;
  return links(html, page)(/^Ontario Weightlifting Records\b(?!.*archiv)/i, attachment(page, 'pdf'));
}

export function qcRecordLinks(html: string) {
  const page = PROVINCE_PAGES.QC;
  const find = links(html, page);
  return {
    men: find(/^Records Hommes Provinciaux .*Nouvelles catégories/i, attachment(page, 'pdf')),
    women: find(/^Records Femmes Provinciaux .*Nouvelles catégories/i, attachment(page, 'pdf')),
    masters: find(/^Records Maîtres Hommes\/Femmes\b(?!.*archiv)/i, attachment(page, 'xlsx')),
  };
}

export function skRecordLinks(html: string) {
  const find = links(html, PROVINCE_PAGES.SK);
  return {
    men: find(/^SWA Male Records$/i, sheetWorkbookUrl),
    women: find(/^SWA Female Records$/i, sheetWorkbookUrl),
    masters: find(/^SWA Masters Records$/i, sheetWorkbookUrl),
  };
}

export function mbRecordLinks(html: string, mastersHtml: string) {
  const find = links(html, PROVINCE_PAGES.MB);
  const download = (href: string) => {
    const id = driveFileId(href);
    return id ? driveDownloadUrl(id) : null;
  };
  const page = PROVINCE_PAGES.MB_MASTERS;
  return {
    men: find(/^MWA Senior Provincial Records\s*[-–—]\s*Men\b(?!.*archiv)/i, download),
    women: find(/^MWA Senior Provincial Records\s*[-–—]\s*Women\b(?!.*archiv)/i, download),
    masters: links(mastersHtml, page)(/^_?MWA \(\d+ BW categories\) Masters Records\b(?!.*archiv)/i, attachment(page, 'pdf')),
  };
}

export function nsRecordsCsv(html: string) {
  const sheet = /\b(?:var|const|let)\s+SHEET\s*=\s*['"]([\w-]{40,})['"]/.exec(html)?.[1];
  if (!sheet && botChallengeOf(html) === null) throw new Error('missing Nova Scotia records sheet');
  if (sheet && sheet !== NOVA_SCOTIA_SHEET) throw new Error(`Nova Scotia records moved to sheet ${sheet}: check it, then update NOVA_SCOTIA_SHEET`);
  return gvizCsvFirstTab(NOVA_SCOTIA_SHEET) + '&sheet=Records';
}
