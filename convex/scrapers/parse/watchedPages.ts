import { parseHtml, unescapeHtml } from '../lib/html';

export type WatchedPage = { name: string; url: string; selector: string; pdfLinks?: boolean };

export const WATCHED_PAGES: WatchedPage[] = [
  { name: 'USA Masters Weightlifting Results', url: 'https://usamasters.net/results', selector: '.kv-ee-content' },
  { name: 'USA Masters Weightlifting Qualifying Totals', url: 'https://usamasters.net/qualifying-totals', selector: '.kv-ee-row.kv-ee-position' },
  { name: 'USA Masters Weightlifting Events', url: 'https://usamasters.net/events', selector: '.kv-ee-content' },
  { name: 'USA Masters Weightlifting Records', url: 'https://usamasters.net/masters-records-grand-slam', selector: '.kv-ee-row.kv-ee-position' },
  {
    name: 'USA Weightlifting 2026 National Event Qualifying Totals',
    url: 'https://www.usaweightlifting.org/2026-usa-weightlifting-national-event-qualifying-totals',
    selector: '.content-tile-block',
    pdfLinks: true,
  },
  {
    name: 'USA Weightlifting 2027 National Event Qualifying Totals',
    url: 'https://www.usaweightlifting.org/2027-USA-Weightlifting-National-Event-Qualifying-Totals',
    selector: '.content-tile-block',
    pdfLinks: true,
  },
  {
    name: 'British Weightlifting British Championships Athlete Information',
    url: 'https://britishweightlifting.org/british-championships/',
    selector: '.bwl-ai',
    pdfLinks: true,
  },
  {
    name: 'British Weightlifting Age Group Championships Athlete Information',
    url: 'https://britishweightlifting.org/age-group-championships/',
    selector: '.bwl-ai',
    pdfLinks: true,
  },
  {
    name: 'Weightlifting Canada Qualifying Standards for International Events',
    url: 'https://weightliftingcanada.ca/resources/qualifying-standards-for-international-events/',
    selector: '.resources-page__content',
    pdfLinks: true,
  },
  {
    name: 'Weightlifting Canada Masters 2027 Canadian Masters Championships',
    url: 'https://wchm.ca/2027-canadian-masters-weightlifting-championships/',
    selector: '.entry-content',
    pdfLinks: true,
  },
];

export function pageText(html: string, selector: string, options: { pdfLinks?: boolean } = {}): string {
  const elements = parseHtml(html).querySelectorAll(selector);
  const selected = elements.map((element) => html.slice(element.range[0], element.range[1])).join('\n');
  const pdfs = options.pdfLinks
    ? [
        ...new Set(
          elements.flatMap((element) =>
            element
              .querySelectorAll('a[href]')
              .map((link) => unescapeHtml(link.getAttribute('href') ?? '').trim())
              .filter((href) => /\.pdf(?:[?#]|$)/i.test(href)),
          ),
        ),
      ].map((href) => `PDF: ${href}`)
    : [];
  const visible = selected.replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, '');
  const blocks = visible.replace(/<\/?(?:div|p|h[1-6]|li|ul|ol|table|tr|section|article|header|footer|br)\b[^>]*>/gi, '\n$&\n');
  return [
    ...unescapeHtml(blocks.replace(/<[^>]*>/g, ''))
      .split(/\r?\n/)
      .filter((line) => line.trim() !== '')
      .map((line) => line.trimEnd()),
    ...pdfs,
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
