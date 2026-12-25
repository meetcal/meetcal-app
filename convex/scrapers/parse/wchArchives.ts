import { findDate } from './wchDates';
import { ONTARIO_MASTERS, ONTARIO_SENIORS } from '../../lib/wch';
import { parseHtml } from '../lib/html';
import { sheetWorkbookUrl, uniqueByUrl, type ResultFile } from './wchListings';
import { WCH_RECORDS_PAGE } from './wchRecords';

export const ON_NATIONAL_PAGES = ['https://www.onweightlifting.ca/national-results', 'https://www.onweightlifting.ca/canadian-juniors', ONTARIO_SENIORS, ONTARIO_MASTERS];
export const ON_CHALLENGES = 'https://www.onweightlifting.ca/clubchallenge-results';

const nationalUploads = 'https://weightliftingcanada.ca/wp-content/uploads/';
const ARCHIVE_SUPPLEMENTS = [
  ['2021/03/2021-NB-Champ-Results-CWFHC-CMWFHCM.pdf', '2021 New Brunswick Championships', '2021-02-27'],
  ['2022/03/2022-Canadian-Invitational-Final-Results.pdf', '2022 Canadian Invitational', null],
  ['2020/09/Final-Results-Package.pdf', '2024 Canadian Youth Championships', null],
] as const;

const clean = (text: string) => text.replace(/\s+/g, ' ').trim();

function checkedPdf(href: string, base: string): string | null {
  if (!URL.canParse(href, base)) return null;
  const url = new URL(href, base);
  if (!/^https?:$/.test(url.protocol) || !/\.pdf$/i.test(url.pathname)) return null;
  if (url.hostname === 'weightliftingcanada.ca') url.protocol = 'https:';
  return url.href;
}

export function parseWchArchive(html: string): ResultFile[] {
  const files: ResultFile[] = [];
  for (const event of parseHtml(html).querySelectorAll('.events__month-event')) {
    const name = clean(event.querySelector('.events__month-event--title')?.text ?? '');
    const when = clean(event.querySelector('.events__month-event--date')?.text ?? '');
    if (!name || /international|elite|pan american|world championships/i.test(`${name} ${when}`)) continue;
    const date = findDate(when, () => null)?.date ?? null;
    const title = name.replace(/\s*\/\s*Championnats?.*$/i, '');
    for (const link of event.querySelectorAll('.events__month-event--results a[href]')) {
      for (const href of (link.getAttribute('href') ?? '').trim().split(/\s+(?=https?:\/\/)/)) {
        const sheet = sheetWorkbookUrl(href);
        const url = sheet ?? checkedPdf(href, WCH_RECORDS_PAGE);
        if (!url || url.includes('attachauth=')) continue;
        files.push({ source: 'national', url, title, date, format: sheet ? 'xlsx' : 'pdf' });
      }
    }
  }
  if (files.length === 0) return [];
  for (const [path, title, date] of ARCHIVE_SUPPLEMENTS) files.push({ source: 'national', url: nationalUploads + path, title, date, format: 'pdf' });
  return uniqueByUrl(files);
}

const NATIONAL_EVENT = /\b(20\d{2})\s+Canadian\s+(Junior|Senior|Masters?)\b/i;

export function parseOnArchive(html: string, page: string): ResultFile[] {
  const files: ResultFile[] = [];
  for (const link of parseHtml(html).querySelectorAll('a[href]')) {
    if (!/^(current )?results$/i.test(clean(link.text))) continue;
    const url = checkedPdf(link.getAttribute('href') ?? '', page);
    if (!url) continue;
    const lines = link.parentNode?.parentNode?.querySelectorAll('p, h2, h3').map((p) => clean(p.text)) ?? [];
    const match = NATIONAL_EVENT.exec(lines.join(' '));
    if (!match) continue;
    const group = /^masters?$/i.test(match[2] ?? '') ? 'Masters' : match[2];
    const date = findDate(lines.join(' '), () => Number(match[1]))?.date ?? null;
    files.push({ source: 'ontarioArchive', title: `${match[1]} Canadian ${group} Championships`, date, url, format: 'pdf' });
  }
  return uniqueByUrl(files);
}

export function parseOnChallenges(html: string): ResultFile[] {
  const files: ResultFile[] = [];
  for (const link of parseHtml(html).querySelectorAll('a[href]')) {
    const url = checkedPdf(link.getAttribute('href') ?? '', ON_CHALLENGES);
    const label = clean(link.text);
    if (!url || !/club challenge/i.test(label)) continue;
    files.push({ source: 'clubChallenge', title: 'Ontario Club Challenge', date: null, url, format: 'pdf' });
  }
  return uniqueByUrl(files);
}
