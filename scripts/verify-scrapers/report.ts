import * as Schema from 'effect/Schema';

export const REPORT_VERSION = 1;

const FieldChange = Schema.Struct({ field: Schema.String, before: Schema.Unknown, after: Schema.Unknown });
export type FieldChange = typeof FieldChange.Type;

const RecordChange = Schema.Struct({
  table: Schema.String,
  kind: Schema.Literals(['add', 'update', 'remove']),
  key: Schema.String,
  fields: Schema.Array(FieldChange),
});
export type RecordChange = typeof RecordChange.Type;

const Check = Schema.Struct({
  severity: Schema.Literals(['error', 'warning']),
  kind: Schema.Literals([
    'source-failed',
    'nothing-read',
    'source-unreachable',
    'write-refused',
    'request-refused',
    'nothing-parsed',
    'invalid-date',
    'missing-time-zone',
    'missing-venue',
    'invalid-total',
    'record-drop',
    'broken-pdf',
    'fallback-source',
  ]),
  message: Schema.String,
});
export type Check = typeof Check.Type;

const DocumentLine = Schema.Struct({ kind: Schema.Literals(['same', 'removed', 'added']), text: Schema.String, oldLine: Schema.Number, newLine: Schema.Number });
export type DocumentLine = typeof DocumentLine.Type;

const DocumentReport = Schema.Struct({
  title: Schema.String,
  url: Schema.String,
  comparedWith: Schema.NullOr(Schema.String),
  added: Schema.Number,
  removed: Schema.Number,
  hunks: Schema.Array(Schema.Array(DocumentLine)),
  omittedLines: Schema.Number,
});
export type DocumentReport = typeof DocumentReport.Type;

const TableCounts = Schema.Struct({ table: Schema.String, before: Schema.Number, after: Schema.Number, added: Schema.Number, updated: Schema.Number, removed: Schema.Number });
export type TableCounts = typeof TableCounts.Type;

const VERDICTS = ['clean', 'changes', 'unread', 'problems'] as const;

const JobReport = Schema.Struct({
  job: Schema.String,
  label: Schema.String,
  federations: Schema.Array(Schema.String),
  verdict: Schema.Literals(VERDICTS),
  durationMs: Schema.Number,
  checks: Schema.Array(Check),
  tables: Schema.Array(TableCounts),
  showsRefusedChanges: Schema.Boolean,
  changes: Schema.Array(RecordChange),
  documents: Schema.Array(DocumentReport),
});
export type JobReport = typeof JobReport.Type;

const Report = Schema.Struct({
  version: Schema.Literal(REPORT_VERSION),
  generatedAt: Schema.String,
  deployment: Schema.Struct({ name: Schema.String, production: Schema.Boolean }),
  jobs: Schema.Array(JobReport),
});
export type Report = typeof Report.Type;

export const decodeReport = Schema.decodeUnknownEffect(Schema.fromJsonString(Report));

const LEAVES_ROWS_UNCHECKED: ReadonlySet<Check['kind']> = new Set(['source-unreachable', 'nothing-read']);

export const passes = ({ verdict }: Pick<JobReport, 'verdict'>) => verdict === 'clean' || verdict === 'changes';

export const verdictOf = (checks: readonly Check[], changes: readonly RecordChange[], documents: readonly DocumentReport[]): JobReport['verdict'] => {
  if (checks.some((check) => check.severity === 'error')) return 'problems';
  if (checks.some((check) => LEAVES_ROWS_UNCHECKED.has(check.kind))) return 'unread';
  return changes.length > 0 || documents.some((document) => document.hunks.length > 0) ? 'changes' : 'clean';
};

const VERDICT_LINES: Readonly<Record<JobReport['verdict'], string>> = { clean: 'clean', changes: 'changes', unread: 'not fully read', problems: 'problems' };
const MARKS = { add: '+', update: '~', remove: '-' } as const;
const PRINTED_CHANGES = 20;

const shown = (value: unknown) => (value === null || value === undefined ? '(none)' : typeof value === 'string' ? value : JSON.stringify(value));

const fieldText = ({ field, before, after }: FieldChange) => `${field} ${shown(before)} -> ${shown(after)}`;

const changeText = ({ table, kind, key, fields }: RecordChange) => `  ${MARKS[kind]} ${table} ${key}${kind === 'update' ? `: ${fields.map(fieldText).join(', ')}` : ''}`;

function jobText(job: JobReport): string {
  const lines = [`${job.label} (${job.job}): ${VERDICT_LINES[job.verdict]}`];
  for (const { table, before, after, added, updated, removed } of job.tables) lines.push(`  ${table}: ${before} stored, ${after} after the sync; ${added} to add, ${updated} to update, ${removed} to remove`);
  for (const { severity, kind, message } of job.checks) lines.push(`  ${severity.toUpperCase()} ${kind}: ${message}`);
  if (job.showsRefusedChanges) lines.push('  The changes below are what the sync would write if the refused removal were allowed:');
  for (const change of job.changes.slice(0, PRINTED_CHANGES)) lines.push(changeText(change));
  if (job.changes.length > PRINTED_CHANGES) lines.push(`  … ${job.changes.length - PRINTED_CHANGES} more in the report`);
  for (const { title, added, removed, hunks } of job.documents) if (hunks.length) lines.push(`  source changed: ${title} (+${added} -${removed} lines)`);
  return lines.join('\n');
}

export const reportText = (report: Report) => report.jobs.map(jobText).join('\n\n');
