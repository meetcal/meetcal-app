import { readFileSync } from 'node:fs';

import { withFooter } from './footer';

const text = (html: string) => html.replace(/<[^>]*>/g, '');
const ACCOUNT =
  'MeetCal LLC, 4030 Wake Forest Rd Ste 349, Raleigh, NC 27609, United States. You received this email because you have a MeetCal or Atlas account. Unsubscribe: unsubscribe link.';
const template = '<body><p>Hello</p><div><p \nstyle="margin:0"><a href="[unsubscribe_url]">Unsubscribe</a></p></div></body>';

it("replaces a template's bare unsubscribe line with the whole footer", () => {
  const sent = withFooter(template, 'account');
  expect(text(sent)).toBe(`Hello${ACCOUNT}`);
  expect(sent.match(/href="\[unsubscribe_url\]"/g)).toHaveLength(1);
});

it('names why a subscriber without an account gets the email', () => {
  expect(text(withFooter(template, 'subscriber'))).toContain('because you subscribed to updates from MeetCal. Unsubscribe:');
});

it('changes nothing the second time, and adds the footer to an email that has no unsubscribe line', () => {
  const once = withFooter(template, 'account');
  expect(withFooter(once, 'account')).toBe(once);
  expect(text(withFooter('<body><p>Hello</p></body>', 'account'))).toBe(`Hello${ACCOUNT}`);
});

it('refuses an email it cannot give exactly one footer', () => {
  expect(() => withFooter('<p>Hello</p>', 'account')).toThrow('no place for the footer');
  expect(() => withFooter(template + template, 'account')).toThrow('found 2 paragraphs');
  expect(() => withFooter('<body><a href="[unsubscribe_url]">Unsubscribe</a></body>', 'account')).toThrow('found 0 paragraphs and 1 links');
});

it("gives the postal address of the website's legal pages", () => {
  const address = '4030 Wake Forest Rd Ste 349, Raleigh, NC 27609';
  expect(ACCOUNT).toContain(address);
  expect(readFileSync('web/shells/terms.html', 'utf8')).toContain(address);
});
