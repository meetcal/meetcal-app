import * as Effect from 'effect/Effect';

import { isRecord } from '../../convex/lib/json';
import { hunksOf, lineDiff, type LineOp } from '../../convex/scrapers/lib/diff';
import { unescapeHtml } from '../../convex/scrapers/lib/html';
import { pdfLines } from '../../convex/scrapers/lib/pdf';
import { readLegacyWorkbook } from '../../convex/scrapers/lib/wchLegacyWorkbook';
import { readWorkbook } from '../../convex/scrapers/lib/xlsxRead';
import { pageText } from '../../convex/scrapers/parse/watchedPages';
import { fileFormat } from '../../convex/scrapers/lib/fileFormat';
import { UNBLOCK_URL } from '../../convex/scrapers/lib/browserless';
import { NEW_ENGLAND_ACCESS_TOKENS_URL } from '../../convex/scrapers/parse/wso/newEngland';
import { attempt, attemptAsync } from '../effects/script-error';
import { requestKey, type Exchange } from './network';
import type { DocumentLine, DocumentReport } from './report';

const CONTEXT_LINES = 3;
const MAX_LINE_LENGTH = 400;
const MAX_COMPARED_CELLS = 16_000_000;
const MAX_REPORTED_LINES = 600;

export type SourceDocument = { key: string; url: string; title: string; lines: string[] };

const decoded = (body: Uint8Array) => new TextDecoder().decode(body);

const looksLikeHtml = (text: string) => /<\/?[a-z][^>]*>/i.test(text);

const visibleLines = (html: string) => {
  const inBody = pageText(html, 'body', { pdfLinks: true });
  return (inBody || unescapeHtml(html.replace(/<[^>]*>/g, '\n'))).split('\n');
};

function jsonLines(value: unknown, path = ''): string[] {
  if (Array.isArray(value)) return value.flatMap((item, index) => jsonLines(item, `${path}[${index}]`));
  if (isRecord(value)) return Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).flatMap(([key, item]) => jsonLines(item, path ? `${path}.${key}` : key));
  if (typeof value === 'string' && looksLikeHtml(value)) return [`${path}:`, ...visibleLines(`<body>${value}</body>`)];
  return [`${path}: ${String(value)}`];
}

function textLines(text: string): string[] {
  try {
    return jsonLines(JSON.parse(text));
  } catch {
    return looksLikeHtml(text) ? visibleLines(text) : text.split(/\r?\n/);
  }
}

const bodyLines = Effect.fnUntraced(function* (body: Uint8Array) {
  const format = fileFormat(body);
  if (format === 'pdf') {
    const pages = yield* attemptAsync(() => pdfLines(Uint8Array.from(body), { asDisplayed: true }));
    return pages.flat();
  }
  return yield* attempt(() => {
    if (format === null) return textLines(decoded(body));
    const sheets = format === 'xlsx' ? readWorkbook(body) : readLegacyWorkbook(body);
    return sheets.flatMap(({ name, rows }) => [`[${name}]`, ...rows.map((row) => row.join(' | '))]);
  });
});

const EMAIL_ADDRESS = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const PHONE_NUMBER = /(?<=tel:|"phone":")\+?[\d ().-]{7,}|(?<![\w/.-])(?:\+?1[ .-]?)?(?:\(\d{3}\) ?\d{3}[ .-]|\d{3}([.-])\d{3}\1)\d{4}(?![\w/-])/gi;

export const withoutContacts = (text: string, email: string, phone: string) => text.replace(EMAIL_ADDRESS, email).replace(PHONE_NUMBER, phone);
const WRAPPED_LINE = new RegExp(`.{1,${MAX_LINE_LENGTH}}(?:\\s|$)|.{${MAX_LINE_LENGTH}}`, 'g');

const wrapped = (line: string) => withoutContacts(line.replace(/\s+/g, ' ').trim(), '(email address)', '(phone number)').match(WRAPPED_LINE)?.map((part) => part.trim()) ?? [];

const decodedName = (name: string) => {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
};

const pageOf = ({ url, body }: Exchange): string => {
  if (url !== UNBLOCK_URL || body === null) return url;
  const asked: unknown = JSON.parse(body);
  return isRecord(asked) && typeof asked.url === 'string' ? asked.url : url;
};

function titleOf(url: string): string {
  const { hostname, pathname, searchParams } = new URL(url);
  const file = decodedName(pathname.split('/').filter(Boolean).at(-1) ?? '');
  const tab = searchParams.get('gid');
  return [hostname, file, tab === null ? '' : `tab ${tab}`].filter(Boolean).join(', ');
}

export const documentsOf = Effect.fnUntraced(function* (exchanges: readonly Exchange[]) {
  const documents = new Map<string, SourceDocument>();
  for (const exchange of exchanges) {
    const { response } = exchange;
    if (!response || response.status !== 200 || exchange.url === NEW_ENGLAND_ACCESS_TOKENS_URL) continue;
    const url = yield* attempt(() => pageOf(exchange));
    const lines = yield* bodyLines(response.body).pipe(Effect.catch((failure) => Effect.succeed([`(unreadable: ${failure.message})`])));
    const key = requestKey(exchange);
    const title = yield* attempt(() => titleOf(url));
    documents.set(key, { key, url, title, lines: lines.flatMap(wrapped) });
  }
  return [...documents.values()];
});

const extensionOf = (url: string) => /\.([a-z]+)$/i.exec(new URL(url).pathname)?.[1]?.toLowerCase() ?? '';

export function pairedWithOld(current: readonly SourceDocument[], old: readonly SourceDocument[]): { now: SourceDocument; before: SourceDocument | null }[] {
  const oldByKey = new Map(old.map((document) => [document.key, document]));
  const currentKeys = new Set(current.map((document) => document.key));
  const replaced = old.filter((document) => !currentKeys.has(document.key));
  const arrived = current.filter((document) => !oldByKey.has(document.key));
  const successorOf = (document: SourceDocument) => {
    const sameKind = (other: SourceDocument) => extensionOf(other.url) === extensionOf(document.url);
    const candidates = replaced.filter(sameKind);
    const rivals = arrived.filter(sameKind);
    return candidates.length === rivals.length ? (candidates[rivals.indexOf(document)] ?? null) : null;
  };
  return current.map((now) => ({ now, before: oldByKey.get(now.key) ?? successorOf(now) }));
}

export function noLongerRead(current: readonly SourceDocument[], old: readonly SourceDocument[]): SourceDocument[] {
  const matched = new Set(pairedWithOld(current, old).map(({ before }) => before));
  return old.filter((document) => !matched.has(document));
}

const KINDS: Readonly<Record<LineOp['kind'], DocumentLine['kind']>> = { ' ': 'same', '-': 'removed', '+': 'added' };

function opsBetween(before: readonly string[], after: readonly string[]): LineOp[] {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start += 1;
  let end = 0;
  while (end < before.length - start && end < after.length - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end += 1;
  const same = (text: string, aLine: number, bLine: number): LineOp => ({ kind: ' ', text, aLine, bLine });
  const oldMiddle = before.slice(start, before.length - end);
  const newMiddle = after.slice(start, after.length - end);
  const middle =
    oldMiddle.length * newMiddle.length <= MAX_COMPARED_CELLS
      ? lineDiff(oldMiddle, newMiddle)
      : [
          ...oldMiddle.map((text, i): LineOp => ({ kind: '-', text, aLine: i + 1, bLine: 0 })),
          ...newMiddle.map((text, i): LineOp => ({ kind: '+', text, aLine: oldMiddle.length, bLine: i + 1 })),
        ];
  return [
    ...before.slice(0, start).map((text, i) => same(text, i + 1, i + 1)),
    ...middle.map((op) => ({ ...op, aLine: op.aLine + start, bLine: op.bLine + start })),
    ...before.slice(before.length - end).map((text, i) => same(text, before.length - end + i + 1, after.length - end + i + 1)),
  ];
}

export function documentReport(now: SourceDocument, before: SourceDocument | null, comparedWith: string | null): DocumentReport {
  const about = { title: now.title, url: now.url };
  if (before === null) return { ...about, comparedWith: null, added: 0, removed: 0, hunks: [], omittedLines: 0 };
  const ops = opsBetween(before.lines, now.lines);
  const hunks: DocumentLine[][] = [];
  let reported = 0;
  let omittedLines = 0;
  for (const [start, end] of hunksOf(ops, CONTEXT_LINES)) {
    const kept = ops.slice(start, Math.min(end + 1, start + MAX_REPORTED_LINES - reported));
    omittedLines += end + 1 - start - kept.length;
    reported += kept.length;
    if (kept.length) hunks.push(kept.map(({ kind, text, aLine, bLine }) => ({ kind: KINDS[kind], text, oldLine: aLine, newLine: bLine })));
  }
  const renamed = before.url === now.url ? comparedWith : `${comparedWith}: ${before.title}`;
  return { ...about, comparedWith: renamed, added: ops.filter((op) => op.kind === '+').length, removed: ops.filter((op) => op.kind === '-').length, hunks, omittedLines };
}
