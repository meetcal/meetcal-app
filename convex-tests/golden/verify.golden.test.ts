import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { WATCHED_PAGES } from '../../convex/scrapers/parse/watchedPages';
import { documentsOf } from '../../scripts/verify-scrapers/documents';
import { loadGolden } from '../../scripts/verify-scrapers/golden';
import type { TableRows } from '../../scripts/verify-scrapers/memory-convex';
import { replayTransport, type Transport } from '../../scripts/verify-scrapers/network';
import { passes } from '../../scripts/verify-scrapers/report';
import { runJob, verifyJob } from '../../scripts/verify-scrapers/run';

const verifyOptions = (seed: TableRows, transport: Transport) => ({ seed, transport, federations: [], baseline: null });

const goldenRows = async (name: string) => {
  const golden = loadGolden(name);
  const transport = replayTransport(golden.exchanges);
  const { rows } = await runJob(golden.job, { seed: golden.seed, transport });
  return { transport, exchanges: golden.exchanges, rows };
};

describe('verifying a scraper', () => {
  it('finds nothing to change when Convex already holds what the source says', async () => {
    const { transport, exchanges, rows } = await goldenRows('bwl-standards');
    const { report } = await verifyJob('bwl-standards', {
      ...verifyOptions({ standards: rows.standards?.after ?? [] }, transport),
      baseline: { label: 'Golden snapshot', documents: await documentsOf(exchanges) },
    });
    expect(report).toMatchObject({ verdict: 'clean', checks: [], changes: [], tables: [{ table: 'standards', before: 128, after: 128 }] });
  });

  it('shows the update, the addition and the removal a sync would write', async () => {
    const { transport, rows } = await goldenRows('bwl-standards');
    const [edited, missing, ...same] = rows.standards?.after ?? [];
    const seed = { standards: [{ ...edited, standardA: 999 }, ...same, { ...missing, weightClass: '1kg' }] };
    const { report } = await verifyJob('bwl-standards', verifyOptions(seed, transport));
    expect(report.changes.map(({ kind }) => kind).sort()).toEqual(['add', 'remove', 'update']);
    expect(report.changes.find(({ kind }) => kind === 'update')?.fields).toEqual([{ field: 'standardA', before: 999, after: edited?.standardA }]);
  });

  it('reports a removal the shrink guard refuses, and what it would have removed', async () => {
    const { transport, rows } = await goldenRows('bwl-standards');
    const stored = rows.standards?.after ?? [];
    const retired = stored.map((row, i) => ({ ...row, weightClass: `${i + 1}kg old` }));
    const { report } = await verifyJob('bwl-standards', verifyOptions({ standards: [...stored, ...retired] }, transport));
    expect(report.verdict).toBe('problems');
    expect(report.checks.map(({ kind }) => kind)).toContain('write-refused');
    expect(report.showsRefusedChanges).toBe(true);
    expect(report.tables).toEqual([{ table: 'standards', before: 256, after: 128, added: 0, updated: 0, removed: 128 }]);
  });

  it('fails when a page no longer holds what the parser reads', async () => {
    const { report } = await verifyJob('bwl-standards', verifyOptions({}, async () => ({ status: 200, contentType: 'text/html', body: new TextEncoder().encode('<html><body>New site</body></html>') })));
    expect(report.verdict).toBe('problems');
    expect(report.checks[0]).toMatchObject({ severity: 'error' });
  });
});

describe('a run that read less than it should', () => {
  it('is not clean when the site refuses every request', async () => {
    const { report } = await verifyJob('bwl-standards', verifyOptions({}, async () => ({ status: 403, contentType: 'text/html', body: new Uint8Array() })));
    expect(report.checks.map(({ kind }) => kind)).toContain('source-unreachable');
    expect(passes(report)).toBe(false);
  });

  it('is not clean when --only names no source', async () => {
    const { report } = await verifyJob('wso-records', { ...verifyOptions({}, replayTransport([])), only: ['Ohoi'] });
    expect(report.checks[0]).toMatchObject({ severity: 'error', kind: 'nothing-read' });
  });

  it('is not clean when the page that links the qualifying totals file has moved', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(loadGolden('wch-masters-totals').recordedAt) });
    onTestFinished(() => void vi.useRealTimers());
    const { rows } = await goldenRows('wch-masters-totals');
    const moved: Transport = async () => ({ status: 200, contentType: 'text/html', body: new TextEncoder().encode('<html><body>We have moved</body></html>') });
    const { report } = await verifyJob('wch-masters-totals', verifyOptions({ qualifying_totals: rows.qualifying_totals?.after }, moved));
    expect(report.checks).toContainEqual(expect.objectContaining({ severity: 'error', kind: 'nothing-read', message: expect.stringContaining('holds 208 of its rows') }));
  });

  it('is not clean when a stored start list is empty at the source', async () => {
    const { exchanges, rows } = await goldenRows('entries');
    const { seed } = loadGolden('entries');
    const emptied: Transport = async (request) => {
      const { body, ...response } = await replayTransport(exchanges)(request);
      const answer = JSON.parse(new TextDecoder().decode(body)) as Record<string, unknown>;
      return { ...response, body: new TextEncoder().encode(JSON.stringify('data' in answer ? { ...answer, total: 0, data: [] } : answer)) };
    };
    const { report } = await verifyJob('entries', verifyOptions({ ...seed, athletes: rows.athletes?.after }, emptied));
    expect(report.checks).toContainEqual(expect.objectContaining({ severity: 'error', kind: 'nothing-parsed', message: expect.stringContaining('918 athletes') }));
  });

  it('shows a source the scraper used to read and no longer does', async () => {
    const { transport, rows } = await goldenRows('bwl-standards');
    const baseline = { label: 'Earlier', documents: [{ key: 'https://a.test/gone.xlsx', url: 'https://a.test/gone.xlsx', title: 'gone', lines: ['Total 200'] }] };
    const { report } = await verifyJob('bwl-standards', { ...verifyOptions({ standards: rows.standards?.after ?? [] }, transport), baseline });
    expect(report.verdict).toBe('changes');
    expect(report.documents.find(({ url }) => url === 'https://a.test/gone.xlsx')).toMatchObject({ title: 'gone (no longer read)', removed: 1 });
  });
});

const MASTERS_PAGES = WATCHED_PAGES.flatMap(({ federation, url, selector }) => (federation === 'USAMW' && typeof selector === 'string' ? [{ url, classes: selector.replaceAll('.', ' ').trim() }] : []));

const mastersSite =
  (text: string): Transport =>
  async ({ url }) => {
    const watched = MASTERS_PAGES.find((candidate) => candidate.url === url);
    const html = `<html><body><div class="${watched?.classes}"><p>${text}</p></div></body></html>`;
    return { status: watched ? 200 : 404, contentType: 'text/html', body: new TextEncoder().encode(watched ? html : '') };
  };

const mastersRows = async (seed: TableRows, transport: Transport) => {
  const { rows, refused } = await runJob('urlwatch', { seed, transport });
  expect(refused).toEqual([]);
  return { watched_pages: (rows.watched_pages?.after ?? []).filter(({ url }) => MASTERS_PAGES.some((candidate) => candidate.url === url)) };
};

describe('verifying the watched pages', () => {
  it('compares a page with the text before its last alert, and sends no email', async () => {
    vi.stubEnv('URLWATCH_EMAIL', 'someone@example.com');
    const seen = await mastersRows({}, mastersSite('Total 200'));
    const alerted = await mastersRows(seen, mastersSite('Total 205'));
    const { report } = await verifyJob('urlwatch', { ...verifyOptions(alerted, mastersSite('Total 205')), federations: ['USAMW'] });
    expect(report.checks).toEqual([]);
    expect(report.documents).toHaveLength(MASTERS_PAGES.length);
    for (const { comparedWith, hunks } of report.documents) {
      expect(comparedWith).toMatch(/^Before the change on /);
      expect(hunks.flat().map(({ kind, text }) => `${kind} ${text}`)).toEqual(['removed Total 200', 'added Total 205']);
    }
  });

  it('keeps the text a change replaced, which a failed read leaves alone', async () => {
    const seen = await mastersRows({}, mastersSite('one'));
    expect(seen.watched_pages[0]).not.toHaveProperty('previousText');
    const changed = await mastersRows(seen, mastersSite('two'));
    const failed = await mastersRows(changed, async () => ({ status: 404, contentType: '', body: new Uint8Array() }));
    expect(failed.watched_pages.map(({ text, previousText }) => [text, previousText])).toEqual(MASTERS_PAGES.map(() => ['two', 'one']));
  });

  it('flags a PDF link that is broken', async () => {
    const page = WATCHED_PAGES.find(({ url }) => url.endsWith('/british-championships/'));
    const site: Transport = async ({ url }) => {
      const answers = url === page?.url;
      return { status: answers ? 200 : 404, contentType: 'text/html', body: new TextEncoder().encode(answers ? '<html><body><div class="bwl-ai"><a href="/totals.pdf">Totals</a><a href="https://[bad/x.pdf">Bad</a></div></body></html>' : '') };
    };
    const { report } = await verifyJob('urlwatch', { ...verifyOptions({}, site), federations: ['BWL'] });
    expect(report.checks.filter(({ kind }) => kind === 'broken-pdf').map(({ message }) => message)).toEqual([
      'https://britishweightlifting.org/british-championships/ links to https://[bad/x.pdf, which is not an address',
      'https://britishweightlifting.org/totals.pdf answered 404',
    ]);
  });
});
