import { brokenPdfChecks, failureChecks, fallbackChecks, missingFileChecks, rowChecks, unavailableChecks } from './checks';
import type { StoredRow } from './memory-convex';
import type { Exchange } from './network';

const NOW = Date.parse('2026-12-25T00:00:00Z');

const meet = (fields: Partial<StoredRow> = {}): StoredRow => ({
  _id: 'm1',
  name: 'National Masters',
  startDate: '2027-04-21',
  endDate: '2027-04-25',
  timeZone: 'America/Chicago',
  venueCity: 'Memphis',
  venueState: 'TN',
  status: 'upcoming',
  ...fields,
});

const kinds = (row: StoredRow, before: StoredRow[] = []) => rowChecks({ meets: { before, after: [row] } }, NOW).map(({ severity, kind }) => `${severity} ${kind}`);

it('passes a sound meet', () => {
  expect(kinds(meet())).toEqual([]);
});

it.each([
  ['a date that does not exist', { startDate: '2027-02-30' }, 'error invalid-date'],
  ['an end before its start', { endDate: '2027-04-20' }, 'error invalid-date'],
  ['a run of months', { endDate: '2027-08-25' }, 'error invalid-date'],
  ['a far-off year', { startDate: '2099-01-01', endDate: '2099-01-02' }, 'error invalid-date'],
  ['no time zone', { timeZone: '' }, 'error missing-time-zone'],
  ['no city', { venueCity: 'TBD' }, 'warning missing-venue'],
])('flags %s', (_name, fields, expected) => {
  expect(kinds(meet(fields))).toEqual([expected]);
});

it('only warns about a problem Convex already stores', () => {
  const stored = meet({ timeZone: '' });
  expect(kinds(stored, [stored])).toEqual(['warning missing-time-zone']);
});

it('leaves completed meets alone', () => {
  expect(kinds(meet({ status: 'completed', timeZone: '' }))).toEqual([]);
});

const standards = (count: number, from = 0) => Array.from({ length: count }, (_, i): StoredRow => ({ _id: String(from + i), ageCategory: 'Senior', gender: 'Men', weightClass: `${from + i}kg`, standardA: 200, standardB: 190 }));

it('flags a large record drop as an error, a middling one as a warning, and a small one not at all', () => {
  const before = standards(100);
  const dropTo = (kept: number) => rowChecks({ standards: { before, after: before.slice(0, kept) } }, NOW).map(({ severity, kind }) => `${severity} ${kind}`);
  expect(dropTo(10)).toEqual(['error record-drop']);
  expect(dropTo(85)).toEqual(['warning record-drop']);
  expect(dropTo(97)).toEqual([]);
  expect(dropTo(0)).toEqual(['error nothing-parsed', 'error record-drop']);
});

it('flags a B standard above the A standard, but not a class without a B standard', () => {
  const checked = (standardB: number) => rowChecks({ standards: { before: [], after: [{ ...standards(1)[0]!, standardB }] } }, NOW).map(({ kind }) => kind);
  expect(checked(210)).toEqual(['invalid-total']);
  expect(checked(0)).toEqual([]);
});

const exchange = (url: string, body: string, status = 200): Exchange => ({ method: 'GET', url, body: null, response: { status, contentType: 'text/html', body: new TextEncoder().encode(body) } });

it('flags a PDF link that is gone, answers a page, or does not answer', () => {
  const checks = brokenPdfChecks([
    exchange('https://a.test/good.pdf', '%PDF-1.7'),
    exchange('https://a.test/gone.pdf', '', 404),
    exchange('https://a.test/page.pdf?dl=1', '<html>'),
    { method: 'GET', url: 'https://a.test/dead.pdf', body: null, response: null, error: 'timed out' },
    exchange('https://a.test/page', '<html>'),
  ]);
  expect(checks.map(({ message }) => message)).toEqual(['https://a.test/gone.pdf answered 404', 'https://a.test/page.pdf?dl=1 answered text/html, not a PDF', 'https://a.test/dead.pdf: timed out']);
});

it('judges a source by its last answer', () => {
  const busy = exchange('https://a.test/', '', 429);
  expect(unavailableChecks([busy, exchange('https://a.test/', 'ok')])).toEqual([]);
  expect(unavailableChecks([busy])).toEqual([expect.objectContaining({ severity: 'warning', kind: 'source-unreachable' })]);
});

it('tells a source that did not answer from one that no longer parses and from a refused write', () => {
  const kindOf = (message: string) => failureChecks(new Error(message)).map(({ severity, kind }) => `${severity} ${kind}`);
  expect(kindOf('GET https://a.test failed with 503')).toEqual(['warning source-unreachable']);
  expect(kindOf('GET https://usamasters.net/events failed with 474')).toEqual(['warning source-unreachable']);
  expect(kindOf('GET https://a.test/events failed with 404')).toEqual(['error source-failed']);
  expect(kindOf('missing Nova Scotia records sheet')).toEqual(['error source-failed']);
  expect(kindOf('refusing to delete 77 of 176 stored classes')).toEqual(['error write-refused']);
});

it('says when the IWF records came from Wikipedia', () => {
  expect(fallbackChecks('iwf-world-records', [exchange('https://en.wikipedia.org/w/api.php', '')])).toHaveLength(1);
  expect(fallbackChecks('iwf-world-records', [exchange('https://iwf.sport/', '')])).toEqual([]);
});

describe('missingFileChecks', () => {
  const notFound = { year: 2028, fileUrl: null, sets: [] };
  const total = (eventName: string, ageCategory: string) => ({ eventName, ageCategory });

  it('reports a missing file only when the job already stored rows for that year', () => {
    const masters = total('2028 Canadian Masters Championships', 'Masters 30');
    const national = total('2028 Canadian Junior Championships', 'Junior');
    expect(missingFileChecks('wch-masters-totals', notFound, [masters, national])).toMatchObject([{ severity: 'error', kind: 'nothing-read' }]);
    expect(missingFileChecks('wch-masters-totals', notFound, [national])).toEqual([]);
    expect(missingFileChecks('wch-qualifying-totals', notFound, [masters])).toEqual([]);
    expect(missingFileChecks('wch-qualifying-totals', notFound, [total('2027 Canadian Junior Championships', 'Junior')])).toEqual([]);
  });
});
