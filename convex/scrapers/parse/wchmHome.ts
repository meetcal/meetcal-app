import { parseHtml, type HTMLElement } from '../lib/html';
import { squash } from '../../lib/normalize';

export const WCHM_HOME = 'https://wchm.ca/';

const COMPETITIONS = 'section.ev .home, section.ev li';

export type WchmCompetition = { name: string; dates: string; href: string | null };

const spacedText = (element: HTMLElement | null) => squash(element?.childNodes.map((node) => node.text).join(' ') ?? '');

export function upcomingWchmCompetitions(html: string): WchmCompetition[] {
  const competitions = parseHtml(html)
    .querySelectorAll(COMPETITIONS)
    .map((item) => ({
      name: spacedText(item.querySelector('h3, .nm strong')),
      dates: spacedText(item.querySelector('p strong, .dt')),
      href: item.querySelector('a[href]')?.getAttribute('href') ?? null,
    }));
  if (!competitions.length) throw new Error('the WCHM homepage lists no upcoming competitions where the parser looks (parse/wchmHome.ts COMPETITIONS)');
  if (competitions.some(({ name }) => name === '')) throw new Error('the WCHM homepage lists an upcoming competition without a readable name');
  return competitions;
}

export const wchmCompetitionLines = (html: string): string =>
  upcomingWchmCompetitions(html)
    .map(({ name, dates }) => (dates ? `${name}: ${dates}` : name))
    .join('\n');
