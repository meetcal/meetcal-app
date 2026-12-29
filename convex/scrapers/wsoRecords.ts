'use node';

import * as Effect from 'effect/Effect';
import { type RegionScrape, type WsoResult, type WsoSource, replaceWso, syncWsoSources } from './lib/regionalRecords';
import type { WsoRecord } from './lib/recordClass';
import { itemAt } from '../lib/json';
import { v } from 'convex/values';
import { internalAction } from '../_generated/server';
import { absoluteUrl, fetchJson, fetchPdf, fetchText, postJson, requested, type RequestOptions, SLOW_SITE_TIMEOUT_MS, THROTTLED_RETRY } from './lib/http';
import { decoding, parsing, runScraper, SourceUnreadable } from './lib/sourceError';
import { unescapeHtml } from './lib/html';
import { pdfLines, pdfRunLines } from './lib/pdf';
import {
  gidOf,
  gvizCsvByGid,
  resolveTabs,
  sheetExportCsvByGid,
  sheetHtmlViewUrl,
  sheetIdOf,
  sheetTabList,
  type SheetTab,
  type TabRef,
} from './parse/wso/common';
import { carolinaLayout, floridaLayout, parseSideBySide, type SideBySide } from './parse/wso/sideBySide';
import { consolidateRecords, NEW_JERSEY_TABS, parseNewJerseyTab } from './parse/wso/newJersey';
import { parseTnkyTab, TNKY_SHEET_ID, tnkyTabs } from './parse/wso/tnky';
import { OHIO_SHEET_ID, OHIO_TAB_GIDS, OHIO_TABS, parseOhioTab } from './parse/wso/ohio';
import { PAWV_TABS, parsePawvTab } from './parse/wso/pawv';
import { illinoisPdfHref, parseIllinois } from './parse/wso/illinois';
import { mountainSouthPdfUrls, parseMountainSouth } from './parse/wso/mountainSouth';
import { newYorkPdfUrls, parseNewYork } from './parse/wso/newYork';
import {
  NEW_ENGLAND_ACCESS_TOKENS_URL,
  NEW_ENGLAND_ITEMS_QUERY_URL,
  NEW_ENGLAND_MAX_PAGES,
  NEW_ENGLAND_PAGE_SIZE,
  newEnglandAccessToken,
  newEnglandItemsPage,
  newEnglandItemsQuery,
  parseNewEngland,
} from './parse/wso/newEngland';
import { MISSOURI_VALLEY_URL, missouriValleyLines, parseMissouriValley } from './parse/wso/missouriValley';
import { parseUsawTemplate } from './parse/wso/usawTemplate';
import { FLAT_COLUMNS, parseFlatSheet, type FlatColumns } from './parse/wso/flat';
import { sheetCsvUrl } from './lib/csv';
import { runBudget } from './lib/budget';

export const SHEET_CONCURRENCY = 4;

const pageText = (url: string, options?: RequestOptions) => requested((signal) => fetchText(url, { ...options, signal }));

export const sheetText = (url: string) => pageText(url, { timeoutMs: SLOW_SITE_TIMEOUT_MS, retry: THROTTLED_RETRY });

const sheetTexts = (urls: readonly string[]) => Effect.forEach(urls, sheetText, { concurrency: SHEET_CONCURRENCY });

const tabList = Effect.fnUntraced(function* (sheetId: string) {
  const html = yield* sheetText(sheetHtmlViewUrl(sheetId));
  return yield* parsing(() => sheetTabList(html));
});

type TabFetch = { list?: readonly SheetTab[] } & ({ export?: false; headers?: number } | { export: true; headers?: never });

const tabTexts = Effect.fnUntraced(function* (sheetId: string, refs: readonly TabRef[], options: TabFetch = {}) {
  const list = options.list ?? (yield* tabList(sheetId));
  const gids = yield* parsing(() => resolveTabs(list, refs));
  return yield* sheetTexts(gids.map((gid) => (options.export ? sheetExportCsvByGid(sheetId, gid) : gvizCsvByGid(sheetId, gid, options.headers))));
});

const pdfBytes = (url: string, options?: RequestOptions) => requested((signal) => fetchPdf(url, { ...options, signal }));

function flatTab(wso: string, sheetUrl: string, tab: string | undefined): TabRef {
  if (tab !== undefined) return { name: tab };
  const gid = gidOf(sheetUrl);
  if (!gid) throw new Error(`${wso}: the sheet URL names no tab (gid)`);
  return { gid };
}

const flat = (
  wso: string,
  sheetUrl: string,
  { columns = FLAT_COLUMNS, tab, headers }: { columns?: FlatColumns; tab?: string; headers?: number } = {},
): WsoSource => ({
  wso,
  scrape: Effect.gen(function* () {
    const { ref, sheetId } = yield* parsing(() => ({ ref: flatTab(wso, sheetUrl, tab), sheetId: sheetIdOf(sheetUrl) }));
    const [csv] = yield* tabTexts(sheetId, [ref], { headers });
    return yield* parsing(() => parseFlatSheet(csv ?? '', wso, columns));
  }),
});

type TabParser = (csv: string, wso: string) => WsoRecord[];

function everyPart(wso: string, parts: WsoRecord[][], label: (i: number) => string): WsoRecord[] {
  const empty = parts.map((records, i) => (records.length === 0 ? label(i) : null)).filter((part) => part !== null);
  if (empty.length) throw new Error(`${wso}: parsed 0 records from ${empty.join(', ')} (layout changed?)`);
  return parts.flat();
}

const tabLabel = (ref: TabRef) => ('gid' in ref ? `tab gid ${ref.gid}` : `tab ${JSON.stringify(ref.name)}`);

const tabbed = (
  wso: string,
  sheetUrl: string,
  tabs: [tab: TabRef, parse: TabParser][],
  { finish = (records: WsoRecord[]) => records }: { finish?: (records: WsoRecord[]) => WsoRecord[] } = {},
): WsoSource => ({
  wso,
  scrape: Effect.gen(function* () {
    const sheetId = yield* parsing(() => sheetIdOf(sheetUrl));
    const texts = yield* tabTexts(sheetId, tabs.map(([tab]) => tab));
    return yield* parsing(() => finish(everyPart(wso, tabs.map(([, parse], i) => parse(texts[i] ?? '', wso)), (i) => tabLabel(itemAt(tabs, i)[0]))));
  }),
});

const sideBySide =
  (layout: SideBySide): TabParser =>
  (csv, wso) =>
    parseSideBySide(csv, wso, layout);

const newJersey =
  (age: string): TabParser =>
  (csv, wso) =>
    parseNewJerseyTab(csv, wso, age);

function usawTemplate(csv: string, wso: string): WsoRecord[] {
  const { records, warnings } = parseUsawTemplate(csv, wso);
  for (const warning of warnings) console.log(`wso records (${wso}): ${warning}`);
  return records;
}

const newEnglandRows = Effect.fnUntraced(function* (token: string) {
  const rows: unknown[] = [];
  for (let page = 0; page < NEW_ENGLAND_MAX_PAGES; page++) {
    const query = newEnglandItemsQuery(rows.length);
    const json = yield* requested((signal) => postJson(NEW_ENGLAND_ITEMS_QUERY_URL, query, { headers: { authorization: `Bearer ${token}` }, signal }));
    const items = yield* parsing(() => newEnglandItemsPage(json));
    rows.push(...items);
    if (items.length < NEW_ENGLAND_PAGE_SIZE) return rows;
  }
  return yield* new SourceUnreadable({ message: `New England records run past ${NEW_ENGLAND_MAX_PAGES} pages of ${NEW_ENGLAND_PAGE_SIZE}` });
});

type LinkedPdfs<Lines> = { page: string; links: (html: string) => string[]; read: (bytes: Uint8Array) => Promise<Lines>; parse: (lines: Lines, wso: string) => WsoRecord[] };

const everyLinkedPdf = <Lines>(wso: string, { page, links, read, parse }: LinkedPdfs<Lines>): RegionScrape =>
  Effect.gen(function* () {
    const html = yield* pageText(page);
    const urls = yield* parsing(() => links(html));
    if (!urls.length) return yield* new SourceUnreadable({ message: `No records PDFs found on the ${wso} records page` });
    const pdfs = yield* Effect.forEach(urls, (url) => pdfBytes(url, { timeoutMs: SLOW_SITE_TIMEOUT_MS }).pipe(Effect.flatMap((bytes) => decoding(() => read(bytes)))), { concurrency: 'unbounded' });
    return yield* parsing(() => everyPart(wso, pdfs.map((lines) => parse(lines, wso)), (i) => urls[i] ?? ''));
  });

const DMV_COLUMNS: FlatColumns = { age: 'Age Group', gender: 'Gender', min: 'bodyWeightMin', max: 'Weight Class', lift: 'Lift', record: 'Record', name: 'Name', date: 'Date', location: 'Event' };

export const WSO_SOURCES: WsoSource[] = [
  flat('Georgia', 'https://docs.google.com/spreadsheets/d/1HM1H51pUmhoWDdSUp2RT-mCaUX2a8NB7aUSYVwWT0AU/edit?gid=908416148#gid=908416148'),
  flat('Pacific Northwest', 'https://docs.google.com/spreadsheets/d/1pmZ1j3KJyms0Dlk3xz_VVf6mWq6tqdZj/edit?gid=1648178012#gid=1648178012'),
  flat('California North', 'https://docs.google.com/spreadsheets/d/1ZAs27jQCPYTVgLuQ-feBHSO-BgGjGCewUs0djG23pXQ/edit', { tab: 'Post-Aug2026', headers: 1 }),
  flat('DMV', 'https://docs.google.com/spreadsheets/d/1vYD2H6si9FyEO-Tc24DoFZOmST0r5hCn/edit?gid=799684986#gid=799684986', { columns: DMV_COLUMNS }),
  tabbed('Florida', 'https://docs.google.com/spreadsheets/d/16sNrOTnGrGeXE4L5skgCfE5vLTA7ggpaHWfMQNh0DfQ/view?gid=490899077#gid=490899077', [
    [{ gid: '490899077' }, sideBySide(floridaLayout('U13'))],
    [{ gid: '1300164988' }, sideBySide(floridaLayout('U15'))],
    [{ gid: '1950298087' }, sideBySide(floridaLayout('U17'))],
    [{ gid: '660284224' }, sideBySide(floridaLayout('Junior'))],
    [{ gid: '662417948' }, sideBySide(floridaLayout('Senior'))],
    [{ gid: '1222085467' }, sideBySide(floridaLayout('Masters 35'))],
    [{ gid: '1267986954' }, sideBySide(floridaLayout('Masters 40'))],
    [{ gid: '411054882' }, sideBySide(floridaLayout('Masters 45'))],
    [{ gid: '1758139651' }, sideBySide(floridaLayout('Masters 50'))],
    [{ gid: '1041309770' }, sideBySide(floridaLayout('Masters 55'))],
    [{ gid: '1879007867' }, sideBySide(floridaLayout('Masters 60'))],
    [{ gid: '1005330611' }, sideBySide(floridaLayout('Masters 65'))],
    [{ gid: '1193133330' }, sideBySide(floridaLayout('Masters 70'))],
    [{ gid: '373452428' }, sideBySide(floridaLayout('Masters 75'))],
    [{ gid: '851164639' }, sideBySide(floridaLayout('Masters 80'))],
    [{ gid: '1894058438' }, sideBySide(floridaLayout('Masters 85'))],
    [{ gid: '575067900' }, sideBySide(floridaLayout('Masters 90'))],
  ]),
  tabbed('Carolina', 'https://docs.google.com/spreadsheets/d/1rKFzpkLCT-FE2SzM0qpUOoZ788YHl7dg/view?gid=1785893123#gid=1785893123', [
    [{ gid: '1785893123' }, sideBySide(carolinaLayout('Youth'))],
    [{ gid: '1157313505' }, sideBySide(carolinaLayout('Junior'))],
    [{ gid: '2109027801' }, sideBySide(carolinaLayout('Senior'))],
    [{ gid: '448005775' }, sideBySide(carolinaLayout('Masters'))],
  ]),
  tabbed(
    'New Jersey',
    'https://docs.google.com/spreadsheets/d/1y8mXDBLfqmszlzWhv-4wkeWQZS5Kb9Aj4RnB39CBJmw/edit?gid=0#gid=0',
    NEW_JERSEY_TABS.map(([name, age]) => [{ name }, newJersey(age)]),
    { finish: consolidateRecords },
  ),
  {
    wso: 'Tennessee-Kentucky',
    scrape: Effect.gen(function* () {
      const list = yield* tabList(TNKY_SHEET_ID);
      const tabs = yield* parsing(() => tnkyTabs(list));
      const texts = yield* tabTexts(TNKY_SHEET_ID, tabs.map(({ gid }) => ({ gid })), { headers: 1, list });
      return yield* parsing(() =>
        everyPart('Tennessee-Kentucky', tabs.map((tab, i) => parseTnkyTab(texts[i] ?? '', 'Tennessee-Kentucky', tab.age, tab.gender)), (i) => `tab ${JSON.stringify(itemAt(tabs, i).name)}`),
      );
    }),
  },
  {
    wso: 'Ohio',
    scrape: Effect.gen(function* () {
      const texts = yield* tabTexts(OHIO_SHEET_ID, OHIO_TABS.map((tab) => ({ gid: OHIO_TAB_GIDS[tab] })));
      return yield* parsing(() => everyPart('Ohio', OHIO_TABS.map((tab, i) => parseOhioTab(texts[i] ?? '', 'Ohio', tab)), (i) => `tab ${JSON.stringify(OHIO_TABS[i])}`));
    }),
  },
  {
    wso: 'Pennsylvania-West Virginia',
    scrape: Effect.gen(function* () {
      const baseUrl = 'https://docs.google.com/spreadsheets/d/e/2PACX-1vR8exp9-mwi8dpkZa9-48G-CUVuZ5rAlpOYdMCiNMka25wZ6V2XPLurpgMDtyiarqnQxYrW6dWfQ042/pub';
      const texts = yield* sheetTexts(PAWV_TABS.map((tab) => sheetCsvUrl(baseUrl, tab.gid)));
      return yield* parsing(() =>
        everyPart('Pennsylvania-West Virginia', PAWV_TABS.map((tab, i) => parsePawvTab(texts[i] ?? '', 'Pennsylvania-West Virginia', tab)), (i) => `tab gid ${itemAt(PAWV_TABS, i).gid}`),
      );
    }),
  },
  {
    wso: 'Illinois',
    scrape: Effect.gen(function* () {
      const page = 'https://www.illinoisweightlifting.com/';
      const html = yield* pageText(page);
      const bytes = yield* pdfBytes(yield* parsing(() => absoluteUrl(illinoisPdfHref(unescapeHtml(html)), page)));
      const pages = yield* decoding(() => pdfLines(bytes));
      const { records, warnings } = yield* parsing(() => parseIllinois(pages.flat(), 'Illinois'));
      for (const warning of warnings) console.log(`wso records (Illinois): ${warning}`);
      return records;
    }),
  },
  {
    wso: 'Mountain South',
    scrape: everyLinkedPdf('Mountain South', {
      page: 'https://mountainsouth.org/records/',
      links: mountainSouthPdfUrls,
      read: (bytes) => pdfRunLines(bytes),
      parse: parseMountainSouth,
    }),
  },
  {
    wso: 'New York',
    scrape: everyLinkedPdf('New York', {
      page: 'https://www.nywso.com/state-records',
      links: newYorkPdfUrls,
      read: (bytes) => pdfLines(bytes),
      parse: parseNewYork,
    }),
  },
  {
    wso: 'New England',
    scrape: Effect.gen(function* () {
      const tokens = yield* requested((signal) => fetchJson(NEW_ENGLAND_ACCESS_TOKENS_URL, { signal }));
      const rows = yield* newEnglandRows(yield* parsing(() => newEnglandAccessToken(tokens)));
      return yield* parsing(() => parseNewEngland(rows, 'New England'));
    }),
  },
  {
    wso: 'Missouri Valley',
    scrape: pageText(MISSOURI_VALLEY_URL, { timeoutMs: SLOW_SITE_TIMEOUT_MS }).pipe(Effect.flatMap((html) => parsing(() => parseMissouriValley(missouriValleyLines(html))))),
  },
  {
    wso: 'California South',
    scrape: Effect.gen(function* () {
      const baseUrl = 'https://docs.google.com/spreadsheets/d/e/2PACX-1vRW1MK5A2xQ0Od5qWG6qS2tzUBEa3GrCt75vhHXA4kS4QbPL9sH-ZfUu2kkygm56eS86GgPlK1vdJQQ/pub';
      const csv = yield* sheetText(sheetCsvUrl(baseUrl, '589335192'));
      return yield* parsing(() => parseFlatSheet(csv, 'California South', { ...FLAT_COLUMNS, record: 'WSO record' }));
    }),
  },
  {
    wso: 'Minnesota-Dakotas',
    scrape: sheetText('https://docs.google.com/spreadsheets/d/1tVJuneaIrPigqz5V9dLH9kKMbtU3sQC9/export?format=csv').pipe(Effect.flatMap((csv) => parsing(() => usawTemplate(csv, 'Minnesota-Dakotas')))),
  },
  {
    wso: 'Texas-Oklahoma',
    scrape: Effect.gen(function* () {
      const [detailed] = yield* tabTexts('1gbLq6S4ebW7SGJy4ZyYJZ7ZjOCLjBedjIJzfp9AqIpI', [{ gid: '1649080864' }], { export: true });
      return yield* parsing(() => usawTemplate(detailed ?? '', 'Texas-Oklahoma'));
    }),
  },
];

export const run = internalAction({
  args: { dryRun: v.optional(v.boolean()), only: v.optional(v.array(v.string())), allowShrink: v.optional(v.boolean()) },
  handler: async (ctx, { dryRun, only, allowShrink }): Promise<WsoResult[]> =>
    await runScraper(
      syncWsoSources(
        WSO_SOURCES.filter((s) => !only || only.includes(s.wso)),
        { budget: runBudget(), dryRun: dryRun ?? false, store: (wso, records) => replaceWso(ctx, wso, records, allowShrink ?? false) },
      ),
    ),
});
