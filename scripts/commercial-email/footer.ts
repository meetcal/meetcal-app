const SENDER = 'MeetCal LLC, 4030 Wake Forest Rd Ste 349, Raleigh, NC 27609, United States.';

const UNSUBSCRIBE_URL = '[unsubscribe_url]';

export const FOOTER_REASONS = {
  account: 'you have a MeetCal or Atlas account',
  subscriber: 'you subscribed to updates from MeetCal',
} as const;

export type FooterReason = keyof typeof FOOTER_REASONS;

export const isFooterReason = (value: string | undefined): value is FooterReason => value !== undefined && Object.hasOwn(FOOTER_REASONS, value);

const UNSUBSCRIBE_LINE = /<p\b[^>]*>(?:(?!<\/p>)[^])*?\[unsubscribe_url\](?:(?!<\/p>)[^])*<\/p>/g;

const footerFor = (reason: FooterReason) =>
  `<p style="margin:0;font-size:12px;line-height:1.5;text-align:center;color:#666666">${SENDER} You received this email because ${FOOTER_REASONS[reason]}. Unsubscribe: <a href="${UNSUBSCRIBE_URL}" target="_blank" rel="noopener" style="color:#DA4145">unsubscribe link</a>.</p>`;

export function withFooter(html: string, reason: FooterReason): string {
  const lines = html.match(UNSUBSCRIBE_LINE) ?? [];
  const links = html.split(UNSUBSCRIBE_URL).length - 1;
  if (lines.length !== links || links > 1) throw new Error(`Expected one paragraph with ${UNSUBSCRIBE_URL}, found ${lines.length} paragraphs and ${links} links`);
  const footer = footerFor(reason);
  if (links === 1) return html.replace(UNSUBSCRIBE_LINE, () => footer);
  const end = html.lastIndexOf('</body>');
  if (end === -1) throw new Error(`The email has neither ${UNSUBSCRIBE_URL} nor </body>, so it has no place for the footer`);
  return html.slice(0, end) + footer + html.slice(end);
}
