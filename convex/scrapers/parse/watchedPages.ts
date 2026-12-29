import { ALBERTA_RANKINGS } from '../../lib/wch';
import { sheetTabList } from './wso/common';
import { wchmCompetitionLines, WCHM_HOME } from './wchmHome';
import { WCH_STANDARDS_PAGE } from './wchStandards';
import { botChallengeOf } from '../lib/botChallenge';
import { parseHtml, unescapeHtml } from '../lib/html';

export type WatchedPage = { name: string; federation: 'USAW' | 'USAMW' | 'BWL' | 'WCH'; url: string; selector: string | ((html: string) => string); pdfLinks?: boolean; recordLinks?: boolean };

function publishedTabs(html: string) {
  const tabs = sheetTabList(html);
  if (!tabs.length) throw new Error('missing published spreadsheet tabs');
  return tabs.map(({ name, gid }) => gid + ' ' + name).join('\n');
}

export const WATCHED_PAGES: WatchedPage[] = [
  { name: 'USA Masters Weightlifting Results', federation: 'USAMW', url: 'https://usamasters.net/results', selector: '.kv-ee-content' },
  { name: 'USA Masters Weightlifting Qualifying Totals', federation: 'USAMW', url: 'https://usamasters.net/qualifying-totals', selector: '.kv-ee-row.kv-ee-position' },
  { name: 'USA Masters Weightlifting Events', federation: 'USAMW', url: 'https://usamasters.net/events', selector: '.kv-ee-content' },
  { name: 'USA Masters Weightlifting Records', federation: 'USAMW', url: 'https://usamasters.net/masters-records-grand-slam', selector: '.kv-ee-row.kv-ee-position' },
  {
    name: 'USA Weightlifting 2026 National Event Qualifying Totals',
    federation: 'USAW',
    url: 'https://www.usaweightlifting.org/2026-usa-weightlifting-national-event-qualifying-totals',
    selector: '.content-tile-block',
    pdfLinks: true,
  },
  {
    name: 'USA Weightlifting 2027 National Event Qualifying Totals',
    federation: 'USAW',
    url: 'https://www.usaweightlifting.org/2027-USA-Weightlifting-National-Event-Qualifying-Totals',
    selector: '.content-tile-block',
    pdfLinks: true,
  },
  {
    name: 'British Weightlifting British Championships Athlete Information',
    federation: 'BWL',
    url: 'https://britishweightlifting.org/british-championships/',
    selector: '.bwl-ai',
    pdfLinks: true,
  },
  {
    name: 'British Weightlifting Age Group Championships Athlete Information',
    federation: 'BWL',
    url: 'https://britishweightlifting.org/age-group-championships/',
    selector: '.bwl-ai',
    pdfLinks: true,
  },
  {
    name: 'Weightlifting Canada Qualifying Standards for International Events',
    federation: 'WCH',
    url: WCH_STANDARDS_PAGE,
    selector: '.resources-page__content',
    pdfLinks: true,
  },
  {
    name: 'Weightlifting Canada Masters Championships',
    federation: 'WCH',
    url: WCHM_HOME,
    selector: wchmCompetitionLines,
  },
  { name: 'Alberta Published Workbook', federation: 'WCH', url: ALBERTA_RANKINGS, selector: publishedTabs },
  { name: 'New Brunswick Provincial Records', federation: 'WCH', url: 'https://nbweightlifting.wordpress.com/current-nb-records/', selector: '.entry-content', recordLinks: true },
  { name: 'Prince Edward Island Provincial Records', federation: 'WCH', url: 'https://www.peiweightlifting.ca/records', selector: 'section', recordLinks: true },
];

export function pageText(html: string, selector: WatchedPage['selector'], options: Pick<WatchedPage, 'pdfLinks' | 'recordLinks'> = {}): string {
  const challenge = botChallengeOf(html);
  if (challenge !== null) throw new Error(`the site answered with a ${challenge} bot challenge instead of the page`);
  if (typeof selector === 'function') return selector(html);
  const elements = parseHtml(html).querySelectorAll(selector);
  const selected = elements.map((element) => html.slice(element.range[0], element.range[1])).join('\n');
  const links = new Set<string>();
  if (options.pdfLinks || options.recordLinks) {
    const targets = options.recordLinks ? 'a[href], iframe[src], iframe[data-src]' : 'a[href]';
    for (const element of elements) {
      for (const link of element.querySelectorAll(targets)) {
        const href = unescapeHtml(link.getAttribute('href') ?? link.getAttribute('data-src') ?? link.getAttribute('src') ?? '').trim();
        if (/\.pdf(?:[?#]|$)/i.test(href)) links.add('PDF: ' + href);
        else if (options.recordLinks && /(?:\.xlsx?(?:[?#]|$)|^https:\/\/(?:docs\.google\.com\/spreadsheets|drive\.google\.com)\/)/i.test(href)) links.add('Record book: ' + href);
      }
    }
  }
  const visible = selected.replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, '');
  const blocks = visible.replace(/<\/?(?:div|p|h[1-6]|li|ul|ol|table|tr|section|article|header|footer|br)\b[^>]*>/gi, '\n$&\n');
  return [
    ...unescapeHtml(blocks.replace(/<[^>]*>/g, ''))
      .split(/\r?\n/)
      .filter((line) => line.trim() !== '')
      .map((line) => line.trimEnd()),
    ...links,
  ].join('\n');
}

export function pageChange(previous: { text: string } | null, text: string): 'new' | 'unchanged' | 'changed' {
  if (!previous || previous.text === '') return 'new';
  return previous.text === text ? 'unchanged' : 'changed';
}

export function reportDelivery(env: { URLWATCH_EMAIL?: string; ALERT_EMAIL?: string }): 'send' | 'log' | 'fail' {
  if (env.URLWATCH_EMAIL) return 'send';
  return env.ALERT_EMAIL ? 'fail' : 'log';
}
