import * as Effect from 'effect/Effect';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { isRecord } from '../../convex/lib/json';
import { WATCHED_PAGES } from '../../convex/scrapers/parse/watchedPages';
import { WCHM_HOME } from '../../convex/scrapers/parse/wchmHome';
import { attempt, ScriptError } from '../../scripts/effects/script-error';
import { documentsOf } from '../../scripts/verify-scrapers/documents';
import { loadGolden } from '../../scripts/verify-scrapers/golden';
import type { TableRows } from '../../scripts/verify-scrapers/memory-convex';
import { replayTransport, type Transport } from '../../scripts/verify-scrapers/network';
import { passes } from '../../scripts/verify-scrapers/report';
import { linkChecks, reportedWhenBroken, runJob, verifyJob } from '../../scripts/verify-scrapers/run';

const verifyOptions = (seed: TableRows, transport: Transport) => ({ seed, transport, federations: [], baseline: null });

const goldenRows = async (name: string) => {
  const golden = loadGolden(name);
  const transport = replayTransport(golden.exchanges);
  const { rows } = await Effect.runPromise(runJob(golden.job, { seed: golden.seed, transport }));
  return { transport, exchanges: golden.exchanges, rows };
};

const withoutRetryDelays = async <A>(run: () => Promise<A>) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  onTestFinished(() => void vi.useRealTimers());
  let running = true;
  const answer = run().finally(() => { running = false; });
  while (running) {
    await vi.advanceTimersByTimeAsync(1_000);
    await new Promise((resolve) => { setImmediate(resolve); });
  }
  return await answer;
};

describe('verifying a scraper', () => {
  it('finds nothing to change when Convex already holds what the source says', async () => {
    const { transport, exchanges, rows } = await goldenRows('bwl-standards');
    const { report } = await Effect.runPromise(verifyJob('bwl-standards', {
      ...verifyOptions({ standards: rows.standards?.after ?? [] }, transport),
      baseline: { label: 'Golden snapshot', documents: await Effect.runPromise(documentsOf(exchanges)) },
    }));
    expect(report).toMatchObject({ verdict: 'clean', checks: [], changes: [], tables: [{ table: 'standards', before: 128, after: 128 }] });
  });

  it('shows the update, the addition and the removal a sync would write', async () => {
    const { transport, rows } = await goldenRows('bwl-standards');
    const [edited, missing, ...same] = rows.standards?.after ?? [];
    const seed = { standards: [{ ...edited, standardA: 999 }, ...same, { ...missing, weightClass: '1kg' }] };
    const { report } = await Effect.runPromise(verifyJob('bwl-standards', verifyOptions(seed, transport)));
    expect(report.changes.map(({ kind }) => kind).sort()).toEqual(['add', 'remove', 'update']);
    expect(report.changes.find(({ kind }) => kind === 'update')?.fields).toEqual([{ field: 'standardA', before: 999, after: edited?.standardA }]);
  });

  it('reports a removal the shrink guard refuses, and what it would have removed', async () => {
    const { transport, rows } = await goldenRows('bwl-standards');
    const stored = rows.standards?.after ?? [];
    const retired = stored.map((row, i) => ({ ...row, weightClass: `${i + 1}kg old` }));
    const { report } = await Effect.runPromise(verifyJob('bwl-standards', verifyOptions({ standards: [...stored, ...retired] }, transport)));
    expect(report.verdict).toBe('problems');
    expect(report.checks.map(({ kind }) => kind)).toContain('write-refused');
    expect(report.showsRefusedChanges).toBe(true);
    expect(report.tables).toEqual([{ table: 'standards', before: 256, after: 128, added: 0, updated: 0, removed: 128 }]);
  });

  it('fails when a page no longer holds what the parser reads', async () => {
    const { report } = await Effect.runPromise(verifyJob('bwl-standards', verifyOptions({}, () => Effect.succeed({ status: 200, contentType: 'text/html', body: new TextEncoder().encode('<html><body>New site</body></html>') }))));
    expect(report.verdict).toBe('problems');
    expect(report.checks[0]).toMatchObject({ severity: 'error' });
  });
});

describe('a run that read less than it should', () => {
  it('is not clean when the site refuses every request', async () => {
    const { report } = await Effect.runPromise(verifyJob('bwl-standards', verifyOptions({}, () => Effect.succeed({ status: 403, contentType: 'text/html', body: new Uint8Array() }))));
    expect(report.checks.map(({ kind }) => kind)).toContain('source-unreachable');
    expect(passes(report)).toBe(false);
  });

  it('names every source that failed, not only the job', async () => {
    const down: Transport = () => Effect.succeed({ status: 503, contentType: 'text/html', body: new Uint8Array() });
    const { report } = await withoutRetryDelays(() => Effect.runPromise(verifyJob('bwl-home-nation-records', verifyOptions({}, down))));
    const unreachable = report.checks.filter(({ kind }) => kind === 'source-unreachable').map(({ message }) => message);
    expect(unreachable).toEqual([expect.stringMatching(/Scotland/), expect.stringMatching(/Wales/), expect.stringMatching(/Northern Ireland/)]);
  });

  it('is not clean when --only names no source', async () => {
    const { report } = await Effect.runPromise(verifyJob('wso-records', { ...verifyOptions({}, replayTransport([])), only: ['Ohoi'] }));
    expect(report.checks[0]).toMatchObject({ severity: 'error', kind: 'nothing-read' });
  });

  it('is not clean when the page that links the qualifying totals file, or the homepage that leads to it, has moved', async () => {
    const golden = loadGolden('wch-masters-totals');
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(golden.recordedAt) });
    onTestFinished(() => void vi.useRealTimers());
    const { rows } = await goldenRows('wch-masters-totals');
    const replay = replayTransport(golden.exchanges);
    const moved: Transport = () => Effect.succeed({ status: 200, contentType: 'text/html', body: new TextEncoder().encode('<html><body>We have moved</body></html>') });
    const checksWith = async (transport: Transport) =>
      (await Effect.runPromise(verifyJob('wch-masters-totals', verifyOptions({ qualifying_totals: rows.qualifying_totals?.after }, transport)))).report.checks;
    expect(await checksWith((request) => (request.url === WCHM_HOME ? replay : moved)(request))).toContainEqual(
      expect.objectContaining({ severity: 'error', kind: 'nothing-read', message: expect.stringContaining('holds 208 of its rows') }),
    );
    expect(await checksWith(moved)).toContainEqual(expect.objectContaining({ severity: 'error', message: expect.stringContaining('lists no upcoming competitions') }));
  });

  it('is not clean when a stored start list is empty at the source', async () => {
    const { exchanges, rows } = await goldenRows('entries');
    const { seed } = loadGolden('entries');
    const emptied: Transport = Effect.fnUntraced(function* (request) {
      const { body, ...response } = yield* replayTransport(exchanges)(request);
      const answer = yield* attempt((): unknown => JSON.parse(new TextDecoder().decode(body)));
      return { ...response, body: new TextEncoder().encode(JSON.stringify(isRecord(answer) && 'data' in answer ? { ...answer, total: 0, data: [] } : answer)) };
    });
    const { report } = await Effect.runPromise(verifyJob('entries', verifyOptions({ ...seed, athletes: rows.athletes?.after }, emptied)));
    expect(report.checks).toContainEqual(expect.objectContaining({ severity: 'error', kind: 'nothing-parsed', message: expect.stringContaining('918 athletes') }));
  });

  it('shows a source the scraper used to read and no longer does', async () => {
    const { transport, rows } = await goldenRows('bwl-standards');
    const baseline = { label: 'Earlier', documents: [{ key: 'https://a.test/gone.xlsx', url: 'https://a.test/gone.xlsx', title: 'gone', lines: ['Total 200'] }] };
    const { report } = await Effect.runPromise(verifyJob('bwl-standards', { ...verifyOptions({ standards: rows.standards?.after ?? [] }, transport), baseline }));
    expect(report.verdict).toBe('changes');
    expect(report.documents.find(({ url }) => url === 'https://a.test/gone.xlsx')).toMatchObject({ title: 'gone (no longer read)', removed: 1 });
  });
});

const MASTERS_PAGES = WATCHED_PAGES.flatMap(({ federation, url, selector }) => (federation === 'USAMW' && typeof selector === 'string' ? [{ url, classes: selector.replaceAll('.', ' ').trim() }] : []));

const mastersSite =
  (text: string): Transport =>
  ({ url }) => {
    const watched = MASTERS_PAGES.find((candidate) => candidate.url === url);
    const html = `<html><body><div class="${watched?.classes}"><p>${text}</p></div></body></html>`;
    return Effect.succeed({ status: watched ? 200 : 404, contentType: 'text/html', body: new TextEncoder().encode(watched ? html : '') });
  };

const mastersRows = async (seed: TableRows, transport: Transport) => {
  const { rows, refused } = await Effect.runPromise(runJob('urlwatch', { seed, transport }));
  expect(refused).toEqual([]);
  return { watched_pages: (rows.watched_pages?.after ?? []).filter(({ url }) => MASTERS_PAGES.some((candidate) => candidate.url === url)) };
};

describe('verifying the watched pages', () => {
  it('compares a page with the text before its last alert, and sends no email', async () => {
    vi.stubEnv('URLWATCH_EMAIL', 'someone@example.com');
    vi.stubEnv('ALERT_EMAIL', 'another@example.com');
    onTestFinished(() => void vi.unstubAllEnvs());
    const seen = await mastersRows({}, mastersSite('Total 200'));
    const alerted = await mastersRows(seen, mastersSite('Total 205'));
    const { report } = await Effect.runPromise(verifyJob('urlwatch', { ...verifyOptions(alerted, mastersSite('Total 205')), federations: ['USAMW'] }));
    expect(report.checks).toEqual([]);
    expect(process.env.URLWATCH_EMAIL).toBe('someone@example.com');
    expect(process.env.ALERT_EMAIL).toBe('another@example.com');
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
    const failed = await mastersRows(changed, () => Effect.succeed({ status: 404, contentType: '', body: new Uint8Array() }));
    expect(failed.watched_pages.map(({ text, previousText }) => [text, previousText])).toEqual(MASTERS_PAGES.map(() => ['two', 'one']));
  });

  it('reports a refused PDF link and finishes checking the other links when a download fails', async () => {
    const sent: string[] = [];
    const site: Transport = ({ url }) => {
      sent.push(url);
      if (url.endsWith('/unreachable.pdf')) return Effect.fail(new ScriptError({ message: 'no response' }));
      const html = '<div class="bwl-ai"><a href="https://example.convex.cloud/refused.pdf">Refused</a><a href="/unreachable.pdf">Missing</a><a href="/other.pdf">Other</a></div>';
      const answers = url.endsWith('/british-championships/');
      return Effect.succeed({ status: answers ? 200 : 404, contentType: 'text/html', body: new TextEncoder().encode(answers ? html : '') });
    };
    const { report } = await Effect.runPromise(verifyJob('urlwatch', { ...verifyOptions({}, site), federations: ['BWL'] }));
    expect(sent.some((url) => url.endsWith('/refused.pdf'))).toBe(false);
    expect(report.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'request-refused', message: expect.stringContaining('refused.pdf') }),
      expect.objectContaining({ kind: 'broken-pdf', message: expect.stringContaining('unreachable.pdf: no response') }),
      expect.objectContaining({ kind: 'broken-pdf', message: expect.stringContaining('other.pdf answered 404') }),
    ]));
  });

  it('gives up on a PDF link that never answers, and stops its download', async () => {
    const stopped: string[] = [];
    const site: Transport = ({ url }) => url.endsWith('/hangs.pdf')
      ? Effect.never.pipe(Effect.onInterrupt(() => Effect.sync(() => stopped.push(url))))
      : Effect.succeed({ status: 404, contentType: '', body: new Uint8Array() });
    const checks = await Effect.runPromise(linkChecks(['https://a.test/hangs.pdf', 'https://a.test/gone.pdf'], site, 20));
    expect(checks.map(({ kind, message }) => [kind, message])).toEqual([
      ['broken-pdf', expect.stringMatching(/hangs\.pdf: .*time/i)],
      ['broken-pdf', 'https://a.test/gone.pdf answered 404'],
    ]);
    expect(stopped).toEqual(['https://a.test/hangs.pdf']);
  });

  it('flags a PDF link that is broken', async () => {
    const page = WATCHED_PAGES.find(({ url }) => url.endsWith('/british-championships/'));
    const site: Transport = ({ url }) => {
      const answers = url === page?.url;
      return Effect.succeed({ status: answers ? 200 : 404, contentType: 'text/html', body: new TextEncoder().encode(answers ? '<html><body><div class="bwl-ai"><a href="/totals.pdf">Totals</a><a href="https://[bad/x.pdf">Bad</a></div></body></html>' : '') });
    };
    const { report } = await Effect.runPromise(verifyJob('urlwatch', { ...verifyOptions({}, site), federations: ['BWL'] }));
    expect(report.checks.filter(({ kind }) => kind === 'broken-pdf').map(({ message }) => message)).toEqual([
      'https://britishweightlifting.org/british-championships/ links to https://[bad/x.pdf, which is not an address',
      'https://britishweightlifting.org/totals.pdf answered 404',
    ]);
  });
});

it.each([
  ['a bug in a check', Effect.die(new Error('undefined is not a row'))],
  ['a failed read', Effect.fail(new ScriptError({ message: 'wrapped', cause: new Error('undefined is not a row') }))],
])('reports a job broken by %s instead of ending the run', async (_reason, broken) => {
  const { report, documents } = await Effect.runPromise(reportedWhenBroken('bwl-standards', broken));
  expect(documents).toBeNull();
  expect(report).toMatchObject({ job: 'bwl-standards', verdict: 'problems', checks: [{ severity: 'error', message: expect.stringContaining('undefined is not a row') }] });
});
