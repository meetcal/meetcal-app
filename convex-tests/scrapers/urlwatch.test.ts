import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { unifiedDiff } from '../../convex/scrapers/lib/diff';
import { wchmCompetitionLines } from '../../convex/scrapers/parse/wchmHome';
import { pageChange, pageText, WATCHED_PAGES } from '../../convex/scrapers/parse/watchedPages';

describe('urlwatch', () => {
  it("reduces a page to its selected elements' text, a block per line", () => {
    const html = `<html><body><div class="nav">Home</div>
      <div class="kv-ee-content"><h3>2027 National Masters<span style="display:none;"></span></h3><p>April 21-25, 2027<br>Memphis, TN</p>
      <script>var x = 1;</script><style>.a{}</style></div>
      <div class="kv-ee-content"><p>Tom &amp; Jerry&#39;s   </p></div></body></html>`;
    expect(pageText(html, '.kv-ee-content')).toBe("2027 National Masters\nApril 21-25, 2027\nMemphis, TN\nTom & Jerry's");
    expect(pageText(html, '.missing')).toBe('');
  });

  it('lists the PDFs a page links to, so a replaced qualifying totals PDF shows in the diff (#407)', () => {
    const html = `<div class="nav"><a href="/nav.pdf">Nav</a></div>
      <div class="content-tile-block"><h2>2027 Qualifying Totals</h2><p>Click here to view qualifying totals.</p>
      <a href="https://cdn.test/2027_-_Qualifying_Totals.pdf"><span>View</span></a>
      <a href="https://cdn.test/2027_-_Qualifying_Totals.pdf">View again</a><a href="/calendar">View Calendar</a>
      <a href="https://cdn.test/a&amp;b.PDF?v=2">Other</a></div>`;
    const lines = pageText(html, '.content-tile-block', { pdfLinks: true }).split('\n');
    expect(lines.slice(0, 2)).toEqual(['2027 Qualifying Totals', 'Click here to view qualifying totals.']);
    expect(lines.slice(-2)).toEqual(['PDF: https://cdn.test/2027_-_Qualifying_Totals.pdf', 'PDF: https://cdn.test/a&b.PDF?v=2']);
    expect(lines.filter((line) => line.startsWith('PDF:'))).toHaveLength(2);
    expect(pageText(html, '.content-tile-block')).not.toContain('PDF:');
    expect(WATCHED_PAGES.filter((page) => page.url.includes('usaweightlifting.org')).map((page) => page.pdfLinks)).toEqual([true, true]);
  });

  it("watches the athlete information of BWL's British and age group championships, so their qualification documents show in the diff", () => {
    const bwl = WATCHED_PAGES.filter((page) => page.url.includes('britishweightlifting.org'));
    expect(bwl.map((page) => [page.url, page.selector, page.pdfLinks])).toEqual([
      ['https://britishweightlifting.org/british-championships/', '.bwl-ai', true],
      ['https://britishweightlifting.org/age-group-championships/', '.bwl-ai', true],
    ]);
    const html = `<section class="bwl-ehero"><span>0 Days 0 Hours</span><a href="/2026-results.pdf">Results</a></section>
      <section class="bwl-ai alignfull"><h2>Athlete information</h2><p>Competitor information will be available closer to the event.</p>
      <p><a href="https://britishweightlifting.org/wp-content/uploads/2027/01/2027-british-championships-qualification.pdf">Qualification</a></p></section>
      <section class="bwl-results"><a href="/2025-results.pdf">2025 Results</a></section>`;
    expect(pageText(html, '.bwl-ai', { pdfLinks: true }).split('\n')).toEqual([
      'Athlete information',
      'Competitor information will be available closer to the event.',
      'Qualification',
      'PDF: https://britishweightlifting.org/wp-content/uploads/2027/01/2027-british-championships-qualification.pdf',
    ]);
  });

  it("checks the Alberta sheet tabs without reporting changes to individual rankings, and not Alberta's own site, which answers Convex with a bot challenge", () => {
    const workbook = WATCHED_PAGES.find((p) => p.name === 'Alberta Published Workbook');
    if (!workbook) throw new Error('missing Alberta watcher');
    const tab = '{name: "Records", pageUrl: "sheet", gid: "44"}';
    expect(pageText(tab + ' 77kg', workbook.selector)).toBe('44 Records');
    expect(pageText(tab + ' 80kg', workbook.selector)).toBe('44 Records');
    expect(() => pageText('', workbook.selector)).toThrow('tabs');
    expect(WATCHED_PAGES.filter((p) => p.url.includes('albertaweightlifting.com'))).toEqual([]);
  });

  it('names the bot challenge a site answered with instead of failing to read it as the page', () => {
    const siteGround =
      '<html><head><link rel="icon" href="data:;"><meta http-equiv="refresh" content="0;/.well-known/sgcaptcha/?r=%2Fathletes%2Frecords%2F&y=ipc:216.235.222.4:1797864276.202"></meta></head></html>';
    const cloudflare = '<html><head><title>Just a moment...</title></head><body></body></html>';
    for (const page of WATCHED_PAGES) {
      expect(() => pageText(siteGround, page.selector, page)).toThrow('the site answered with a SiteGround bot challenge instead of the page');
    }
    expect(() => pageText(cloudflare, '.entry-content')).toThrow('Cloudflare bot challenge');
    expect(() => pageText('<title>One moment, please...</title>', '.entry-content')).toThrow('Imunify360 bot challenge');
    expect(pageText('<div class="entry-content">Records: see /.well-known/ for details</div>', '.entry-content')).toBe('Records: see /.well-known/ for details');
  });

  it('spots a replacement spreadsheet or embed on provincial pages that still list old classes or rankings', () => {
    const pages = WATCHED_PAGES.filter((page) => page.recordLinks);
    expect(pages.map((page) => new URL(page.url).hostname)).toEqual(['nbweightlifting.wordpress.com', 'www.peiweightlifting.ca']);
    const html = '<section><a href="old.pdf">Records</a><a href="new.xlsx">Sheet</a><a href="/join">Join</a>' +
      '<iframe data-src="https://docs.google.com/spreadsheets/d/key/htmlembed"></iframe><a href="new.xlsx"></a></section>';
    const text = pageText(html, 'section', { recordLinks: true });
    expect(text).toContain('PDF: old.pdf');
    expect(text).toContain('Record book: https://docs.google.com/spreadsheets/d/key/htmlembed');
    expect(text.match(/new.xlsx/g)).toHaveLength(1);
    expect(text).not.toContain('/join');
    expect(pageText(html, 'section', { pdfLinks: true })).not.toContain('Record book:');
    expect(pageText(html.replace('/key/', '/changed/'), 'section', { recordLinks: true })).not.toBe(text);
  });

  it('watches the WCH marker links and the Masters calendar as championships roll over', () => {
    const wch = WATCHED_PAGES.filter((page) => /weightliftingcanada\.ca|wchm\.ca/.test(page.url));
    expect(wch.map((page) => [page.url, page.selector, page.pdfLinks])).toEqual([
      ['https://weightliftingcanada.ca/resources/qualifying-standards-for-international-events/', '.resources-page__content', true],
      ['https://wchm.ca/', wchmCompetitionLines, undefined],
    ]);
    const html = `<header><a href="/menu.pdf">Menu</a></header>
      <div class="entry-content"><h3>Qualifying Totals</h3><p><a href="https://wchm.ca/wp-content/uploads/2026/08/2027-Canadian-Masters-Qualifying-Totals-EN-rev3.pdf">Qualification Totals</a></p></div>`;
    expect(pageText(html, '.entry-content', { pdfLinks: true }).split('\n')).toEqual([
      'Qualifying Totals',
      'Qualification Totals',
      'PDF: https://wchm.ca/wp-content/uploads/2026/08/2027-Canadian-Masters-Qualifying-Totals-EN-rev3.pdf',
    ]);
  });

  it('reads the name and dates of each upcoming competition on the WCHM homepage', () => {
    const home = readFileSync(join(__dirname, 'fixtures/wchm-home-20261229.html'), 'utf8');
    expect(pageText(home, wchmCompetitionLines).split('\n')).toEqual([
      'Canadian Masters Weightlifting Championships: June 18–20, 2027',
      'IMWA World Masters Championships and World Masters Games: May 17–25 2027',
      'Pan American Weightlifting Championships: July 15–18 2027',
      'IMWA World Masters Championships: Jul 31–Aug 8 2028',
    ]);
    expect(pageText('<section class="ev"><div class="home"><h3>Masters Cup</h3></div></section>', wchmCompetitionLines)).toBe('Masters Cup');
    expect(() => pageText(home.replace('class="ev"', 'class="events"'), wchmCompetitionLines)).toThrow('lists no upcoming competitions');
    expect(() => pageText(home.replaceAll('class="nm"', 'class="title"'), wchmCompetitionLines)).toThrow('without a readable name');
  });

  it('diffs line by line with three lines of context, removals first', () => {
    const before = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'].join('\n');
    const after = ['a', 'b', 'c', 'D', 'e', 'f', 'g', 'h', 'i', 'j', 'k'].join('\n');
    expect(unifiedDiff(before, after)).toBe(['@@ -1,10 +1,11 @@', ' a', ' b', ' c', '-d', '+D', ' e', ' f', ' g', ' h', ' i', ' j', '+k'].join('\n'));
    const far = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'l', 'm'].join('\n');
    expect(unifiedDiff(far, far.replace('a', 'A').replace('m', 'M'))).toBe(['@@ -1,4 +1,4 @@', '-a', '+A', ' b', ' c', ' d', '@@ -9,4 +9,4 @@', ' i', ' j', ' l', '-m', '+M'].join('\n'));
    expect(unifiedDiff(before, before)).toBe('');
  });

  it('records a page first read after failed runs, rather than reporting all of it as changed (#576)', () => {
    expect(pageChange(null, 'a')).toBe('new');
    expect(pageChange({ text: '' }, 'a\nb')).toBe('new');
    expect(pageChange({ text: 'a' }, 'a')).toBe('unchanged');
    expect(pageChange({ text: 'a' }, 'b')).toBe('changed');
  });
});
