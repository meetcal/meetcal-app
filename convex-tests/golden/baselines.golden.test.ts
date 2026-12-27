import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as Effect from 'effect/Effect';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { acceptLatest, baselineOf, saveLatest } from '../../scripts/verify-scrapers/baselines';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'verify-scrapers-'));
});
afterEach(() => {
  rmSync(root, { recursive: true });
});

const run = (line: string) => ({ documents: [{ key: 'https://a.test/', url: 'https://a.test/', title: 'a', lines: [line] }] });

it('compares with the last accepted run, not the last run', async () => {
  saveLatest(root, '2026-12-01T00:00:00.000Z', 'urlwatch', run('old'));
  await expect(Effect.runPromise(baselineOf(root, 'urlwatch'))).resolves.toBeNull();
  expect(acceptLatest(root, ['urlwatch', 'standards'])).toEqual(['urlwatch']);
  saveLatest(root, '2026-12-02T00:00:00.000Z', 'urlwatch', run('new'));
  await expect(Effect.runPromise(baselineOf(root, 'urlwatch'))).resolves.toEqual({ label: 'Accepted 2026-12-01', ...run('old') });
});

it('falls back to the golden snapshot, except where its names were replaced', async () => {
  await expect(Effect.runPromise(baselineOf(root, 'wch-standards'))).resolves.toMatchObject({ label: expect.stringMatching(/^Snapshot of \d{4}-\d{2}-\d{2}$/) });
  await expect(Effect.runPromise(baselineOf(root, 'entries'))).resolves.toBeNull();
});

it('ignores an accepted run it cannot read', async () => {
  mkdirSync(join(root, 'accepted'));
  writeFileSync(join(root, 'accepted', 'urlwatch.json'), '{"savedAt":"2026-12-01","documents":[{"url":"https://a.test/"}]}');
  await expect(Effect.runPromise(baselineOf(root, 'urlwatch'))).resolves.toBeNull();
});
