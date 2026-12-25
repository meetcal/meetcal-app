import * as Effect from 'effect/Effect';

import type { OldFormat } from '../../src/lib/old-formats';
import type { Gh } from '../effects/gh';
import { attempt, ScriptError } from '../effects/script-error';

export const OLD_FORMAT_ISSUE_LABEL = 'old-format';
const MAX_ISSUES_READ = 200;

type ExpiredFormat = OldFormat & { name: string };

export const expiredFormats = (formats: Record<string, OldFormat>, today: string): ExpiredFormat[] =>
  Object.entries(formats)
    .filter(([, format]) => format.readUntil <= today)
    .map(([name, format]) => ({ name, ...format }));

const issueTitle = (format: ExpiredFormat): string => `Stop reading the old stored format ${format.name}`;

const issueBody = (format: ExpiredFormat): string =>
  [
    `${format.stored}. The first shipped build that no longer writes it is from ${format.shippedWithoutWriterOn} (${format.writerRemovedBy} removed the writer), and the app kept reading it until ${format.readUntil}.`,
    '',
    `Delete \`${format.name}\` from \`OLD_FORMATS\` in \`src/lib/old-formats.ts\`, then delete every reader that stops compiling, with its tests.`,
  ].join('\n');

const filedIssueTitles = Effect.fnUntraced(function* (gh: Gh) {
  const answer = yield* gh(['issue', 'list', '--state', 'all', '--label', OLD_FORMAT_ISSUE_LABEL, '--limit', String(MAX_ISSUES_READ), '--json', 'title']);
  const listed = yield* attempt((): unknown => JSON.parse(answer));
  if (!Array.isArray(listed)) return yield* new ScriptError({ message: 'gh issue list did not return a list' });
  return new Set(listed.map((entry: { title?: unknown }) => entry.title));
});

export const fileExpiredFormatIssues = Effect.fnUntraced(function* (expired: readonly ExpiredFormat[], gh: Gh) {
  if (expired.length === 0) return [];
  yield* gh(['label', 'create', OLD_FORMAT_ISSUE_LABEL, '--color', 'FBCA04', '--description', 'The app no longer needs to read a format older builds stored', '--force']);
  const filed = yield* filedIssueTitles(gh);
  const unfiled = expired.filter((format) => !filed.has(issueTitle(format)));
  yield* Effect.forEach(
    unfiled,
    (format) => gh(['issue', 'create', '--title', issueTitle(format), '--label', OLD_FORMAT_ISSUE_LABEL, '--body', issueBody(format)]),
    { discard: true },
  );
  return unfiled.map(({ name }) => name);
});
