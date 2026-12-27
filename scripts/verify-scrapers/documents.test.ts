import * as Effect from 'effect/Effect';

import { UNBLOCK_URL } from '../../convex/scrapers/lib/browserless';
import { NEW_ENGLAND_ACCESS_TOKENS_URL } from '../../convex/scrapers/parse/wso/newEngland';
import { documentReport, documentsOf, noLongerRead, pairedWithOld, type SourceDocument } from './documents';
import type { Exchange } from './network';
import { recordChanges } from './record-diff';

const read = (url: string, body: string): Exchange => ({ method: 'GET', url, body: null, response: { status: 200, contentType: '', body: new TextEncoder().encode(body) } });
const document = (url: string, ...lines: string[]): SourceDocument => ({ key: url, url, title: url, lines });

it('reads HTML, JSON and CSV answers as lines of text', async () => {
  const documents = await Effect.runPromise(documentsOf([
    read('https://a.test/page', '<html><body><h1>Events</h1><p>May 1 &amp; 2</p><script>x()</script></body></html>'),
    read('https://a.test/data', '{"rows":[{"name":"Open","html":"<p>Soon</p>"}]}'),
    read('https://a.test/sheet?gid=7', 'Class,Total\r\n55,200'),
    { method: 'GET', url: 'https://a.test/none', body: null, response: null },
  ]));
  expect(documents.map(({ title, lines }) => ({ title, lines }))).toEqual([
    { title: 'a.test, page', lines: ['Events', 'May 1 & 2'] },
    { title: 'a.test, data', lines: ['rows[0].html:', 'Soon', 'rows[0].name: Open'] },
    { title: 'a.test, sheet, tab 7', lines: ['Class,Total', '55,200'] },
  ]);
});

it('compares a renamed PDF with the one it replaced', () => {
  const [page, pdf] = [document('https://a.test/page', 'x'), document('https://a.test/2027.pdf', 'new')];
  const old = [document('https://a.test/page', 'x'), document('https://a.test/2026.pdf', 'old')];
  expect(pairedWithOld([page, pdf], old).map(({ before }) => before?.url)).toEqual(['https://a.test/page', 'https://a.test/2026.pdf']);
  expect(pairedWithOld([page, pdf, document('https://a.test/extra.pdf', '')], old).map(({ before }) => before?.url)).toEqual(['https://a.test/page', undefined, undefined]);
});

it('numbers the changed lines on both sides and leaves out the unchanged middle', () => {
  const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);
  const report = documentReport(document('u', ...lines.with(1, 'second')), document('u', ...lines), 'Earlier');
  expect(report).toMatchObject({ added: 1, removed: 1, omittedLines: 0, comparedWith: 'Earlier' });
  expect(report.hunks).toHaveLength(1);
  expect(report.hunks[0]?.filter((line) => line.kind !== 'same')).toEqual([
    { kind: 'removed', text: 'line 2', oldLine: 2, newLine: expect.any(Number) },
    { kind: 'added', text: 'second', oldLine: expect.any(Number), newLine: 2 },
  ]);
});

it('says when there was nothing to compare with, and when nothing changed', () => {
  expect(documentReport(document('u', 'a'), null, null)).toMatchObject({ comparedWith: null, hunks: [] });
  expect(documentReport(document('u', 'a'), document('u', 'a'), 'Earlier')).toMatchObject({ comparedWith: 'Earlier', hunks: [], added: 0, removed: 0 });
});

it('names the rows a sync adds, updates and removes, field by field', () => {
  const row = (id: string, name: string, fields = {}) => ({ _id: id, _creationTime: 1, updatedAt: 1, name, ...fields });
  const changes = recordChanges('meets', [row('1', 'Same'), row('2', 'Moved', { venue: { city: 'A', state: 'TN' } }), row('3', 'Gone')], [
    { ...row('1', 'Same'), updatedAt: 9 },
    row('2', 'Moved', { venue: { city: 'B', state: 'TN' } }),
    row('4', 'New'),
  ]);
  expect(changes).toEqual([
    { table: 'meets', kind: 'update', key: 'Moved', fields: [{ field: 'venue.city', before: 'A', after: 'B' }] },
    { table: 'meets', kind: 'add', key: 'New', fields: [{ field: 'name', before: null, after: 'New' }] },
    { table: 'meets', kind: 'remove', key: 'Gone', fields: [{ field: 'name', before: 'Gone', after: null }] },
  ]);
});

it('sees a change at the end of a very long line', async () => {
  const paragraph = (total: number) => read('https://a.test/page', `<p>${'word '.repeat(150)}Total ${total}</p>`);
  const [[before], [now]] = [await Effect.runPromise(documentsOf([paragraph(200)])), await Effect.runPromise(documentsOf([paragraph(205)]))];
  expect(documentReport(now!, before!, 'Earlier')).toMatchObject({ added: 1, removed: 1 });
});

it('names the documents a run no longer reads', () => {
  const [page, pdf] = [document('https://a.test/page'), document('https://a.test/totals.pdf')];
  expect(noLongerRead([page], [page, pdf])).toEqual([pdf]);
  expect(noLongerRead([page, document('https://a.test/new.pdf')], [page, pdf])).toEqual([]);
});

it('reads an address with a stray percent sign, hides email addresses and phone numbers but not lifts, and leaves out a site token', async () => {
  const documents = await Effect.runPromise(documentsOf([read('https://a.test/Totals%202027%.csv', 'Ask jo@club.org or (514) 555-0100, tel:+15145550100\nSmith 100 120 2025'), read(NEW_ENGLAND_ACCESS_TOKENS_URL, '{"token":"secret"}')]));
  expect(documents.map(({ title, lines }) => [title, lines])).toEqual([['a.test, Totals%202027%.csv', ['Ask (email address) or (phone number), tel:(phone number)', 'Smith 100 120 2025']]]);
});

it('keeps every page read through the one Browserless address', async () => {
  const unblocked = (url: string): Exchange => ({ ...read(UNBLOCK_URL, `{"content":"<p>${url}</p>"}`), method: 'POST', body: JSON.stringify({ url }) });
  const documents = await Effect.runPromise(documentsOf([unblocked('https://iwf.sport/men'), unblocked('https://iwf.sport/women')]));
  expect(documents.map(({ url }) => url)).toEqual(['https://iwf.sport/men', 'https://iwf.sport/women']);
});

it('compares each page of a POST that names its page in the body with the same page', async () => {
  const page = (offset: number): Exchange => ({ ...read('https://a.test/query', `record ${offset}`), method: 'POST', body: JSON.stringify({ offset }) });
  const documents = await Effect.runPromise(documentsOf([page(0), page(100)]));
  expect(pairedWithOld(documents, documents).map(({ now, before }) => now === before)).toEqual([true, true]);
});
