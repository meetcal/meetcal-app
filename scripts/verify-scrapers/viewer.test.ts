import * as Effect from 'effect/Effect';

import { decodeReport, passes, REPORT_VERSION, reportText, verdictOf, type JobReport, type Report } from './report';
import { reportHtml, sideBySide } from './viewer';

const job = (fields: Partial<JobReport>): JobReport => ({ job: 'standards', label: 'USAW Standards', federations: ['USAW'], verdict: 'clean', durationMs: 1, checks: [], tables: [], showsRefusedChanges: false, changes: [], documents: [], ...fields });
const report = (...jobs: JobReport[]): Report => ({ version: REPORT_VERSION, generatedAt: '2026-12-25T06:00:00.000Z', deployment: { name: 'some-animal-123', production: false }, jobs });

const changed = job({
  verdict: 'changes',
  tables: [{ table: 'standards', before: 1, after: 1, added: 0, updated: 1, removed: 0 }],
  changes: [{ table: 'standards', kind: 'update', key: 'Senior <Men>', fields: [{ field: 'standardA', before: 200, after: 205 }] }],
  documents: [
    {
      title: 'totals.pdf',
      url: 'https://a.test/totals.pdf',
      comparedWith: 'Last accepted run',
      added: 1,
      removed: 1,
      omittedLines: 0,
      hunks: [
        [
          { kind: 'removed', text: 'A 200', oldLine: 4, newLine: 3 },
          { kind: 'added', text: '<script>alert(1)</script>', oldLine: 4, newLine: 4 },
        ],
      ],
    },
  ],
});

it('pairs removed lines with added ones, side by side', () => {
  const line = (kind: 'same' | 'removed' | 'added', text: string) => ({ kind, text, oldLine: 1, newLine: 1 });
  const rows = sideBySide([line('same', 'a'), line('removed', 'b'), line('removed', 'c'), line('added', 'B'), line('same', 'd')]);
  expect(rows.map(({ left, right }) => [left?.text, right?.text])).toEqual([
    ['a', 'a'],
    ['b', 'B'],
    ['c', undefined],
    ['d', 'd'],
  ]);
});

it('shows both sides of a change and escapes everything a federation page wrote', () => {
  const page = reportHtml(report(changed));
  expect(page).toContain('standardA: 200');
  expect(page).toContain('standardA: 205');
  expect(page).toContain('Senior &lt;Men&gt;');
  expect(page).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  expect(page).not.toContain('<script');
});

it('puts problems first and folds the clean jobs', () => {
  const broken = job({ job: 'broken', label: 'Broken', verdict: 'problems', checks: [{ severity: 'error', kind: 'source-failed', message: 'no table' }] });
  const page = reportHtml(report(job({}), changed, broken));
  const order = [...page.matchAll(/<details class="job (\w+)" id="[\w-]+"( open)?>/g)].map(([, verdict, open]) => [verdict, open !== undefined]);
  expect(order).toEqual([
    ['problems', true],
    ['changes', true],
    ['clean', false],
  ]);
  expect(page).toContain('Source read: no, Records sound: yes, Safe to write: yes');
});

it('survives a round trip through its JSON file, and refuses another version', async () => {
  const written = report(changed);
  await expect(Effect.runPromise(decodeReport(JSON.stringify(written)))).resolves.toEqual(written);
  await expect(Effect.runPromise(decodeReport(JSON.stringify({ ...written, version: 0 })))).rejects.toThrow();
});

it('prints each change with its old and new value', () => {
  expect(reportText(report(changed))).toContain('~ standards Senior <Men>: standardA 200 -> 205');
});

it('calls a run with only warnings and no changes clean', () => {
  expect(verdictOf([{ severity: 'warning', kind: 'missing-venue', message: '' }], [], [])).toBe('clean');
  expect(verdictOf([{ severity: 'error', kind: 'missing-venue', message: '' }], changed.changes, [])).toBe('problems');
});

it('fails a run that could not read a source', () => {
  expect(verdictOf([{ severity: 'warning', kind: 'source-unreachable', message: '' }], [], [])).toBe('unread');
  expect(['clean', 'changes', 'unread', 'problems'].filter((verdict) => passes({ verdict: verdict as JobReport['verdict'] }))).toEqual(['clean', 'changes']);
});
