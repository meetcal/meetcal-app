import { escapeHtml } from '../../convex/lib/escapeHtml';
import type { Check, DocumentLine, DocumentReport, JobReport, RecordChange, Report } from './report';

const SHOWN_CHANGES = 400;
const VERDICT_TEXT: Readonly<Record<JobReport['verdict'], string>> = { problems: 'Problems', unread: 'Not fully read', changes: 'Changes to review', clean: 'No changes' };
const verdictText = (job: JobReport) => (job.verdict === 'clean' && job.checks.length > 0 ? 'No changes, with warnings' : VERDICT_TEXT[job.verdict]);
const URGENCY: Readonly<Record<JobReport['verdict'], number>> = { problems: 0, unread: 1, changes: 2, clean: 4 };
const FOLDED_URGENCY = 5;
const urgencyOf = (job: JobReport) => URGENCY[job.verdict] + (job.verdict === 'clean' && job.checks.length > 0 ? 0 : 1);
const KIND_TEXT = { add: 'Add', update: 'Update', remove: 'Remove' } as const;

const STYLE = `
:root{color-scheme:light;--ink:#17212b;--quiet:#566472;--line:#d3dae0;--page:#f3f6f8;--sheet:#fff;--bar:#1d2b3a;--red:#c8202f;--red-wash:#fbe3e4;--green:#0c6b3d;--green-wash:#dcf1e4;--blue:#1c56a8;--blue-wash:#e0eafa}
*{box-sizing:border-box}
body{margin:0;background:var(--page);color:var(--ink);font:15px/1.5 "Avenir Next","Segoe UI",system-ui,sans-serif}
header{background:var(--bar);color:#fff;padding:20px 28px;display:flex;flex-wrap:wrap;gap:8px 32px;align-items:baseline}
h1{font-size:22px;font-weight:650;margin:0}
header p{margin:0;color:#cbd6e0}
main{display:grid;grid-template-columns:290px minmax(0,1fr);gap:28px;padding:24px 28px;max-width:1680px}
nav{position:sticky;top:16px;align-self:start;max-height:calc(100vh - 32px);overflow:auto}
nav a{display:grid;grid-template-columns:auto 1fr;gap:10px;align-items:center;padding:7px 10px;border-radius:8px;color:inherit;text-decoration:none}
nav a:hover{background:#e3e9ee}
a:focus-visible,summary:focus-visible{outline:3px solid var(--blue);outline-offset:2px}
.lights{display:inline-flex;gap:4px;padding:5px 7px;border-radius:7px;background:var(--bar)}
.lights i{width:11px;height:11px;border-radius:50%;background:#fff}
.lights i.no{background:#f2384a;box-shadow:0 0 6px #f2384a}
.job{background:var(--sheet);border:1px solid var(--line);border-radius:10px;margin-bottom:18px;scroll-margin-top:16px}
.job>summary{cursor:pointer;padding:14px 18px;display:flex;gap:14px;align-items:center;list-style:none}
.job>summary::-webkit-details-marker{display:none}
h2{font-size:18px;font-weight:650;margin:0;flex:1}
.verdict{font-weight:600;color:var(--quiet)}
.problems .verdict,.unread .verdict{color:var(--red)}
.changes .verdict{color:var(--blue)}
.body{padding:0 18px 18px}
h3{font-size:15px;font-weight:650;margin:22px 0 8px}
.checks{margin:0;padding:0;list-style:none}
.checks li{padding:7px 0 7px 12px;border-left:4px solid #d99a00;margin-bottom:6px;overflow-wrap:anywhere}
.checks li.error{border-color:var(--red)}
.scroll{overflow-x:auto}
table{border-collapse:collapse;width:100%}
.records th,.records td{text-align:left;vertical-align:top;padding:6px 10px;border-top:1px solid var(--line);overflow-wrap:anywhere}
.records th{font-weight:600;border-top:0;color:var(--quiet)}
.kind{font-weight:600;white-space:nowrap}
.records td:nth-child(2){white-space:nowrap;overflow-wrap:normal}
.add .kind,.new{color:var(--green)}
.remove .kind,.old{color:var(--red)}
.update .kind{color:var(--blue)}
.source{table-layout:fixed;font:13px/1.55 ui-monospace,"SF Mono",Consolas,monospace;margin-bottom:12px}
.source td{padding:1px 8px;vertical-align:top;white-space:pre-wrap;overflow-wrap:anywhere}
.source .n{width:52px;text-align:right;color:var(--quiet);user-select:none}
.source .was{background:var(--red-wash)}
.source .is{background:var(--green-wash)}
.source .none{background:#eef1f4}
.source thead td{font-family:"Avenir Next","Segoe UI",system-ui,sans-serif;font-weight:600;padding:6px 8px}
.gap td{height:12px;background:var(--page)}
.note{color:var(--quiet);margin:6px 0}
code{font:13px ui-monospace,"SF Mono",Consolas,monospace;background:#e8edf1;padding:2px 5px;border-radius:4px}
@media(max-width:900px){main{grid-template-columns:minmax(0,1fr);padding:16px}nav{position:static;max-height:none}header{padding:16px}}
`;

const has = (job: JobReport, kinds: readonly Check['kind'][]) => job.checks.some((check) => kinds.includes(check.kind));

const LIGHTS: readonly { name: string; fails: (job: JobReport) => boolean }[] = [
  { name: 'Source read', fails: (job) => has(job, ['source-failed', 'source-unreachable', 'nothing-read', 'broken-pdf', 'nothing-parsed', 'request-refused']) },
  { name: 'Records sound', fails: (job) => has(job, ['invalid-date', 'missing-time-zone', 'missing-venue', 'invalid-total']) },
  { name: 'Safe to write', fails: (job) => has(job, ['write-refused', 'record-drop']) },
];

function lights(job: JobReport): string {
  const read = LIGHTS.map(({ name, fails }) => ({ name, failed: fails(job) }));
  const label = read.map(({ name, failed }) => `${name}: ${failed ? 'no' : 'yes'}`).join(', ');
  return `<span class="lights" role="img" aria-label="${label}" title="${label}">${read.map(({ failed }) => `<i class="${failed ? 'no' : 'good'}"></i>`).join('')}</span>`;
}

const valueText = (value: unknown) => (value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value));

function changeRow({ table, kind, key, fields }: RecordChange): string {
  const side = (which: 'before' | 'after') => fields.map((field) => ({ name: field.field, value: valueText(field[which]) })).filter(({ value }) => value !== '').map(({ name, value }) => `${escapeHtml(name)}: ${escapeHtml(value)}`).join('<br>');
  return `<tr class="${kind}"><td class="kind">${KIND_TEXT[kind]}</td><td>${escapeHtml(table)}</td><td>${escapeHtml(key)}</td><td class="old">${side('before')}</td><td class="new">${side('after')}</td></tr>`;
}

function recordSection({ tables, changes, showsRefusedChanges }: JobReport): string {
  if (tables.length === 0) return '';
  const counts = tables.map(({ table, before, after, added, updated, removed }) => `${escapeHtml(table)}: ${before} rows now, ${after} after the sync (${added} added, ${updated} updated, ${removed} removed)`);
  const refused = showsRefusedChanges ? '<p>The sync refuses these removals. This is what it would write if they were allowed.</p>' : '';
  const heading = `<h3>Convex Records</h3>${refused}<p class="note">${counts.join('<br>')}</p>`;
  if (changes.length === 0) return heading;
  const more = changes.length > SHOWN_CHANGES ? `<p class="note">${changes.length - SHOWN_CHANGES} more changes are in the JSON report.</p>` : '';
  return `${heading}<div class="scroll"><table class="records"><thead><tr><th>Change</th><th>Table</th><th>Record</th><th>Convex now</th><th>After the sync</th></tr></thead><tbody>${changes.slice(0, SHOWN_CHANGES).map(changeRow).join('')}</tbody></table></div>${more}`;
}

export type SideBySideRow = { left: DocumentLine | null; right: DocumentLine | null };

export function sideBySide(lines: readonly DocumentLine[]): SideBySideRow[] {
  const rows: SideBySideRow[] = [];
  let removed: DocumentLine[] = [];
  let added: DocumentLine[] = [];
  const flush = () => {
    for (let i = 0; i < Math.max(removed.length, added.length); i++) rows.push({ left: removed[i] ?? null, right: added[i] ?? null });
    removed = [];
    added = [];
  };
  for (const line of lines) {
    if (line.kind === 'removed') removed.push(line);
    else if (line.kind === 'added') added.push(line);
    else {
      flush();
      rows.push({ left: line, right: line });
    }
  }
  flush();
  return rows;
}

const cells = (line: DocumentLine | null, number: number | undefined, changed: string) =>
  line === null ? '<td class="n none"></td><td class="none"></td>' : `<td class="n">${number}</td><td class="${line.kind === 'same' ? '' : changed}">${escapeHtml(line.text)}</td>`;

const sourceRow = ({ left, right }: SideBySideRow) => `<tr>${cells(left, left?.oldLine, 'was')}${cells(right, right?.newLine, 'is')}</tr>`;

function documentTable({ title, url, comparedWith, hunks, omittedLines }: DocumentReport): string {
  const body = hunks.map((lines) => sideBySide(lines).map(sourceRow).join('')).join('<tr class="gap"><td colspan="4"></td></tr>');
  const omitted = omittedLines ? `<p class="note">${omittedLines} more lines are not shown.</p>` : '';
  return `<p><a href="${escapeHtml(url)}">${escapeHtml(title)}</a></p><div class="scroll"><table class="source"><colgroup><col style="width:52px"><col><col style="width:52px"><col></colgroup><thead><tr><td colspan="2">${escapeHtml(comparedWith ?? '')}</td><td colspan="2">Live now</td></tr></thead><tbody>${body}</tbody></table></div>${omitted}`;
}

function sourceSection({ documents }: JobReport): string {
  if (documents.length === 0) return '';
  const changed = documents.filter((document) => document.hunks.length > 0);
  const fresh = documents.filter((document) => document.comparedWith === null);
  const same = documents.length - changed.length - fresh.length;
  const links = (list: readonly DocumentReport[]) => list.map(({ url, title }) => `<a href="${escapeHtml(url)}">${escapeHtml(title)}</a>`).join('<br>');
  return [
    '<h3>Source Text</h3>',
    same ? `<p class="note">${same} of ${documents.length} sources read the same as before.</p>` : '',
    fresh.length ? `<p class="note">No earlier copy to compare with:<br>${links(fresh)}</p>` : '',
    ...changed.map(documentTable),
  ].join('');
}

const checksSection = ({ checks }: JobReport) =>
  checks.length ? `<h3>Checks</h3><ul class="checks">${checks.map(({ severity, message }) => `<li class="${severity}"><b>${severity === 'error' ? 'Error' : 'Warning'}.</b> ${escapeHtml(message)}</li>`).join('')}</ul>` : '';

const NEXT_STEP: Readonly<Record<JobReport['verdict'], (job: string) => string>> = {
  problems: (job) => `Fix the parser or the source, then run <code>bun run verify-scrapers --job ${job}</code> again. Until then the scheduled run fails or writes these records.`,
  unread: (job) => `Some of this source did not answer, so its rows were not compared. Run <code>bun run verify-scrapers --job ${job}</code> again later or from another network.`,
  changes: (job) => `If this is right, the next scheduled run writes it. Run <code>bun run verify-scrapers --accept --job ${job}</code> to keep this source text as the copy to compare with.`,
  clean: () => '',
};

const WATCHED_PAGE_STEP = 'Convex stores only the text of these pages. If the change is one a scraper reads, check that scraper with <code>bun run verify-scrapers --federation …</code>.';

function jobSection(job: JobReport): string {
  const next = job.verdict === 'changes' && job.tables.length === 0 ? WATCHED_PAGE_STEP : NEXT_STEP[job.verdict](escapeHtml(job.job));
  return `<details class="job ${job.verdict}" id="${escapeHtml(job.job)}"${urgencyOf(job) === FOLDED_URGENCY ? '' : ' open'}><summary>${lights(job)}<h2>${escapeHtml(job.label)}</h2><span class="verdict">${verdictText(job)}</span></summary><div class="body">${checksSection(job)}${recordSection(job)}${sourceSection(job)}${next ? `<h3>Next Step</h3><p>${next}</p>` : ''}</div></details>`;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export function reportHtml(report: Report): string {
  const jobs = [...report.jobs].sort((a, b) => urgencyOf(a) - urgencyOf(b));
  const count = (verdict: JobReport['verdict']) => jobs.filter((job) => job.verdict === verdict).length;
  const summary = `${plural(count('problems'), 'source has', 'sources have')} problems, ${count('unread')} not fully read, ${count('changes')} changed, ${count('clean')} unchanged`;
  const nav = jobs.map((job) => `<a href="#${escapeHtml(job.job)}">${lights(job)}<span>${escapeHtml(job.label)}</span></a>`).join('');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Scraper Check</title><style>${STYLE}</style></head><body><header><h1>Scraper Check</h1><p>${summary}</p><p>Compared with ${report.deployment.production ? 'production' : 'dev'} (${escapeHtml(report.deployment.name)}) on ${escapeHtml(report.generatedAt.slice(0, 16).replace('T', ' at '))} UTC</p></header><main><nav aria-label="Sources">${nav}</nav><div>${jobs.map(jobSection).join('')}</div></main></body></html>`;
}
