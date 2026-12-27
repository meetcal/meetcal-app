import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as Effect from 'effect/Effect';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { canonicalJson } from '../../convex/lib/json';
import { brokenPdfChecks, rowChecks } from '../../scripts/verify-scrapers/checks';
import { goldenNames, loadGolden } from '../../scripts/verify-scrapers/golden';
import { VERIFIED_JOBS } from '../../scripts/verify-scrapers/jobs';
import { replayTransport } from '../../scripts/verify-scrapers/network';
import { recordContent } from '../../scripts/verify-scrapers/record-diff';
import { runJob } from '../../scripts/verify-scrapers/run';

const updating = process.env.MEETCAL_UPDATE_FIXTURES === '1';

const expectedRowsFile = (name: string) => join(import.meta.dirname, 'fixtures', name, 'expected.jsonl');
const expectedRows = (name: string) => readFileSync(expectedRowsFile(name), 'utf8').trimEnd().split('\n');

afterEach(() => {
  vi.useRealTimers();
});

describe('golden scraper snapshots', () => {
  it('covers every verified job except the watched pages, whose answer is the page text itself', () => {
    expect(goldenNames()).toEqual(
      Object.keys(VERIFIED_JOBS)
        .filter((job) => job !== 'urlwatch')
        .sort(),
    );
  });

  it.each(goldenNames())('%s stores the rows its snapshot is known to hold', async (name) => {
    const golden = loadGolden(name);
    const recordedAt = Date.parse(golden.recordedAt);
    vi.useFakeTimers({ toFake: ['Date'], now: recordedAt });
    const { rows, refused, failure, exchanges } = await Effect.runPromise(runJob(golden.job, { seed: golden.seed, transport: replayTransport(golden.exchanges), only: golden.only }));
    expect(failure).toBeNull();
    expect(refused).toEqual([]);
    expect(exchanges.filter((exchange) => exchange.response === null)).toEqual([]);
    const stored = Object.entries(rows).flatMap(([table, { after }]) => after.map((row) => canonicalJson({ table, ...recordContent(row) })));
    const checks = [...rowChecks(rows, recordedAt), ...brokenPdfChecks(exchanges)].map(({ severity, kind, message }) => canonicalJson({ check: kind, severity, message }));
    const answer = [...stored, ...checks].sort();
    if (updating) writeFileSync(expectedRowsFile(name), `${answer.join('\n')}\n`);
    expect(stored).not.toEqual([]);
    expect(answer).toEqual(expectedRows(name));
  });
});
