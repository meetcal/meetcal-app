import { MONTH_NUMBERS, pad2 } from '../../lib/dates';
import { isRecord } from '../../lib/json';
import { parseCsv } from '../lib/csv';
import { parseHtml, type HTMLElement } from '../lib/html';
import { sheetExportCsvByGid } from './wso/common';

export type WchSource = 'bc' | 'ab' | 'sk' | 'mb' | 'on' | 'qc' | 'ns' | 'masters';

export type ResultFile = {
  source: WchSource;
  url: string;
  title: string;
  date: string | null;
  format: 'pdf' | 'xlsx';
};

type FileFormat = ResultFile['format'];

export type DriveFileToCheck = { source: WchSource; id: string; title: string; date: string | null };

export type DriveEntry = { id: string; title: string; isFolder: boolean; mimeType: string | null };

export const BC_RESULTS_URL = 'https://bcweightlifting.ca/results';
export const AB_ROOT_FOLDER_ID = '10gZnEjAd9CwmL4uYhnkpXQMLiREA46F9';
export const SK_RESULTS_URL = 'https://www.saskweightlifting.com/results';
export const MB_PAGE_API_URL = 'https://public-api.wordpress.com/wp/v2/sites/mbweightlifting.wordpress.com/pages?slug=competition-results&_fields=content';
export const ON_RESULTS_URL = 'https://www.onweightlifting.ca/ontario-results';
export const QC_EVENTS_URL = 'https://www.fedhaltero.qc.ca/events';
export const NS_RESULTS_CSV_URL = sheetExportCsvByGid('1hQjbbuP6mo2NP8YszTg8nF-cjYy3d-cVxfG6odT7Zj0', '622756617');
export const MASTERS_RESULTS_URL = 'https://wchm.ca/results/';

const driveDownloadUrl = (id: string) => `https://drive.google.com/uc?export=download&id=${id}`;
export const driveViewUrl = (id: string) => `https://drive.google.com/file/d/${id}/view`;
export const driveFolderUrl = (id: string) => `https://drive.google.com/embeddedfolderview?id=${id}`;

const MIME_FORMATS: Readonly<Record<string, FileFormat>> = {
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
};
const DRIVE_FILE_ID = /^https?:\/\/(?:drive|docs)\.google\.com\/(?:file\/d\/|open\?id=|uc\?(?:[^#]*&)?id=)([\w-]{20,})/;
const UPLOADED_OFFICE_FILE = /^https?:\/\/docs\.google\.com\/spreadsheets\/d\/([\w-]{20,39})(?:[/?#]|$)/;
const GOOGLE_HOST = /(?:^|\.)google\.com$/;
const YEAR = /\b((?:19|20)\d{2})\b/;
const SEASON_START_MONTH = 7;

function cleanText(text: string): string {
  return text
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatOfName(name: string): FileFormat | null {
  if (/\.pdf$/i.test(name.trim())) return 'pdf';
  if (/\.xlsx$/i.test(name.trim())) return 'xlsx';
  return null;
}

const DOUBLED_SCHEME = /^[^?#]*https?:?\/\/[^?#]*https?:?\/\//i;

function absoluteUrl(href: string, base: string): URL | null {
  if (DOUBLED_SCHEME.test(href)) return null;
  try {
    return new URL(href.trim(), base);
  } catch {
    return null;
  }
}

function formatOfUrl(url: URL): FileFormat | null {
  const path = safeDecode(url.pathname);
  return formatOfName(path) ?? [...url.searchParams.values()].map(formatOfName).find((format) => format !== null) ?? null;
}

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

export function driveFileId(url: string): string | null {
  return DRIVE_FILE_ID.exec(url)?.[1] ?? null;
}

function isoDate(year: number, month: number, day: number): string | null {
  const instant = new Date(Date.UTC(year, month - 1, day));
  if (instant.getUTCFullYear() !== year || instant.getUTCMonth() !== month - 1 || instant.getUTCDate() !== day) return null;
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

export type YearFor = (month: number) => number | null;

export type FoundDate = { date: string; index: number; length: number };

const MONTH_NAME = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?(?![a-z])';
const DAY_OF_MONTH = '(\\d{1,2})(?:st|nd|rd|th)?(?!\\d)';
const WEEKDAY = '(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day,?\\s*)?';
const ISO_DATE = /(?<!\d)((?:19|20)\d{2})-(\d{1,2})-(\d{1,2})(?:\/(\d{1,2}))?(?!\d)/;
const NUMERIC_DATE = /(?<!\d)(\d{1,2})\/(\d{1,2})\/((?:19|20)\d{2})(?!\d)/;
const NAMED_DATES = new RegExp(
  `${WEEKDAY}${MONTH_NAME}\\s*${DAY_OF_MONTH}(?:\\s*(?:-|–|/|&|to)\\s*(?:${MONTH_NAME}\\s*)?${DAY_OF_MONTH})?(?:\\s*[,.]?\\s*((?:19|20)\\d{2}))?`,
  'gi',
);

const monthNumber = (name: string) => MONTH_NUMBERS[name.slice(0, 3).toLowerCase()] ?? 0;

export function findDate(text: string, yearFor: YearFor): FoundDate | null {
  const iso = ISO_DATE.exec(text);
  if (iso) {
    const [whole, year = '', month = '', day = '', lastDay] = iso;
    const date = isoDate(Number(year), Number(month), Number(lastDay ?? day));
    return date ? { date, index: iso.index, length: whole.length } : null;
  }
  const numeric = NUMERIC_DATE.exec(text);
  if (numeric) {
    const [whole, month = '', day = '', year = ''] = numeric;
    const date = isoDate(Number(year), Number(month), Number(day));
    return date ? { date, index: numeric.index, length: whole.length } : null;
  }
  const namedDates = [...text.matchAll(NAMED_DATES)];
  const named = namedDates[namedDates.length - 1];
  if (!named) return null;
  const [whole, startMonthName = '', startDay = '', endMonthName, endDay, yearText] = named;
  const month = endMonthName ? monthNumber(endMonthName) : monthNumber(startMonthName);
  const year = yearText ? Number(yearText) : yearFor(month);
  if (year === null) return null;
  const date = isoDate(year, month, Number(endDay ?? startDay));
  return date ? { date, index: named.index ?? 0, length: whole.trimEnd().length } : null;
}

function withoutDate(text: string, found: FoundDate): string {
  const before = text.slice(0, found.index).replace(/[\s,:–—-]+$/, '');
  const after = text.slice(found.index + found.length).replace(/^[\s,.:–—-]+/, '');
  return cleanText(before && after ? `${before} ${after}` : before || after);
}

const yearOf = (text: string): number | null => {
  const match = YEAR.exec(text);
  return match ? Number(match[1]) : null;
};

export const seasonYear =
  (seasonStart: number): YearFor =>
  (month) =>
    month >= SEASON_START_MONTH ? seasonStart : seasonStart + 1;

function dateAndTitle(text: string, yearFor: YearFor): { title: string; date: string | null } {
  const found = findDate(text, yearFor);
  if (!found) return { title: text, date: null };
  return { title: withoutDate(text, found) || text, date: found.date };
}

function uniqueBy<Item>(items: Item[], key: (item: Item) => string): Item[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    if (seen.has(key(item))) return false;
    seen.add(key(item));
    return true;
  });
}

export const uniqueByUrl = (files: ResultFile[]) =>
  uniqueBy(
    files.filter(({ title }) => title !== ''),
    ({ url }) => url,
  );

type Piece = { kind: 'heading'; text: string } | { kind: 'text'; text: string } | { kind: 'link'; href: string; text: string };

const HEADING = /^H[1-6]$/;
const BLOCK = /^(?:BR|P|DIV|LI|UL|TR|TD)$/;

function pieces(root: HTMLElement): Piece[] {
  const out: Piece[] = [];
  const visit = (node: HTMLElement) => {
    for (const child of node.childNodes) {
      if (!isElement(child)) {
        out.push({ kind: 'text', text: child.text });
      } else if (child.tagName === 'A') {
        out.push({ kind: 'link', href: child.getAttribute('href') ?? '', text: cleanText(child.text) });
      } else if (HEADING.test(child.tagName)) {
        out.push({ kind: 'heading', text: cleanText(child.text) });
      } else if (BLOCK.test(child.tagName)) {
        out.push({ kind: 'text', text: '\n' });
        visit(child);
        out.push({ kind: 'text', text: '\n' });
      } else {
        visit(child);
      }
    }
  };
  visit(root);
  return out;
}

const isElement = (node: HTMLElement['childNodes'][number]): node is HTMLElement => node.nodeType === 1;

type LinkInContext = { kind: 'link'; href: string; text: string; before: string };

type Streamed = { kind: 'heading'; text: string } | LinkInContext;

const lastLine = (text: string) => {
  const lines = text.split('\n').map(cleanText).filter(Boolean);
  return lines[lines.length - 1] ?? '';
};

function linkStream(root: HTMLElement): Streamed[] {
  const stream: Streamed[] = [];
  let before = '';
  let previous: LinkInContext | null = null;
  for (const piece of pieces(root)) {
    if (piece.kind === 'text') {
      before += piece.text;
      continue;
    }
    if (piece.kind === 'heading') {
      stream.push(piece);
      before = '';
      previous = null;
      continue;
    }
    if (previous && previous.href === piece.href && cleanText(before) === '') {
      previous.text = cleanText(`${previous.text}${piece.text}`);
    } else {
      previous = { kind: 'link', href: piece.href, text: piece.text, before: lastLine(before) };
      stream.push(previous);
    }
    before = '';
  }
  return stream;
}

const linksOf = (stream: Streamed[]) => stream.filter((item): item is LinkInContext => item.kind === 'link');

export function parseBcIndex(html: string): string[] {
  const urls = parseHtml(html)
    .querySelectorAll('a[href^="/results/"]')
    .map((link) => absoluteUrl(link.getAttribute('href') ?? '', BC_RESULTS_URL)?.href)
    .filter((url): url is string => url !== undefined);
  return [...new Set(urls)];
}

const NOT_RESULTS_EN = /start ?list|start ?book|\bteam\b|schedule|entry list|regulation|\brules\b/i;

export function parseBcMeetPage(html: string, pageUrl: string): ResultFile[] {
  const root = parseHtml(html);
  const meet = cleanText(root.querySelector('h1.news-headline')?.text ?? '');
  const eventDate = root
    .querySelectorAll('p')
    .map((p) => cleanText(p.text))
    .find((text) => /^event date:/i.test(text));
  const date = eventDate ? (findDate(eventDate, () => null)?.date ?? null) : null;
  const documents = root.querySelectorAll('a.document-link').flatMap((link) => {
    const url = absoluteUrl(link.getAttribute('href') ?? '', pageUrl);
    const name = cleanText(link.querySelector('.docName')?.text ?? '');
    const format = url ? formatOfUrl(url) : null;
    if (!url || !format || NOT_RESULTS_EN.test(name) || NOT_RESULTS_EN.test(safeDecode(url.pathname))) return [];
    return [{ url: url.href, name, format }];
  });
  return uniqueByUrl(
    documents.map(({ url, name, format }) => ({
      source: 'bc',
      url,
      title: documents.length > 1 && name ? `${meet} - ${name}` : meet || name,
      date,
      format,
    })),
  );
}

export function parseDriveFolder(html: string): DriveEntry[] {
  return parseHtml(html)
    .querySelectorAll('div.flip-entry')
    .flatMap((entry) => {
      const id = (entry.getAttribute('id') ?? '').replace(/^entry-/, '');
      const href = entry.querySelector('a')?.getAttribute('href') ?? '';
      const title = cleanText(entry.querySelector('.flip-entry-title')?.text ?? '');
      const icon = entry.querySelector('.flip-entry-list-icon img')?.getAttribute('src') ?? '';
      if (!id || !title) return [];
      return [{ id, title, isFolder: href.includes('/drive/folders/'), mimeType: /\/type\/(.+)$/.exec(icon)?.[1] ?? null }];
    });
}

const YEAR_FOLDER = /^(?:19|20)\d{2}$/;
const YEARS_FOLDER = /^\W*(?:19|20)\d{2}\W*$/;

function titleInFolder(fileName: string, folder: string): string {
  const name = cleanText(fileName.replace(/\.(?:pdf|xlsx)$/i, '').replace(/\+/g, ' '));
  if (YEAR_FOLDER.test(folder)) return yearOf(name) === null ? `${folder} ${name}` : name;
  return folder && !YEARS_FOLDER.test(folder) ? `${folder} - ${name}` : name;
}

export function driveFolderFiles(source: WchSource, entries: DriveEntry[], folder = ''): ResultFile[] {
  return uniqueByUrl(
    entries.flatMap(({ id, title, isFolder, mimeType }) => {
      const format = isFolder || !mimeType ? undefined : MIME_FORMATS[mimeType];
      if (!format) return [];
      return [{ source, url: driveDownloadUrl(id), title: titleInFolder(title, folder), date: null, format }];
    }),
  );
}

export function driveViewFormat(html: string): FileFormat | null {
  const title = /<title>([^<]*)<\/title>/i.exec(html)?.[1] ?? '';
  return formatOfName(title.replace(/\s+-\s+Google Drive\s*$/i, ''));
}

export const checkedDriveFile = (file: DriveFileToCheck, format: FileFormat): ResultFile => ({
  source: file.source,
  url: driveDownloadUrl(file.id),
  title: file.title,
  date: file.date,
  format,
});

const SK_SEASON = /((?:19|20)\d{2})\s*\/\s*\d{2,4}\b.*\bresults\b/i;
const SK_PART_OF_MEET = /^(?:wcwc\s+)?(?:men|women)['’]?s results$/i;

export function parseSkResults(html: string): { files: ResultFile[]; driveFiles: DriveFileToCheck[] } {
  const files: ResultFile[] = [];
  const driveFiles: DriveFileToCheck[] = [];
  let seasonStart: number | null = null;
  let meetContext = '';
  for (const item of linkStream(parseHtml(html))) {
    if (item.kind === 'heading') {
      if (item.text) seasonStart = Number(SK_SEASON.exec(item.text)?.[1] ?? NaN) || null;
      continue;
    }
    if (/[a-z]/i.test(item.before)) meetContext = item.before.replace(/[\s/–—-]+$/, '');
    if (seasonStart === null || !item.text) continue;
    const season = seasonYear(seasonStart);
    const partOfMeet = SK_PART_OF_MEET.test(item.text) && meetContext !== '';
    const named = partOfMeet ? meetContext : item.text;
    const meet = dateAndTitle(named, (month) => yearOf(named) ?? season(month));
    const title = partOfMeet ? `${meet.title} - ${item.text}` : meet.title;
    const date = meet.date;
    const url = absoluteUrl(item.href, SK_RESULTS_URL);
    if (!url) continue;
    const driveId = driveFileId(url.href) ?? UPLOADED_OFFICE_FILE.exec(url.href)?.[1] ?? null;
    if (driveId) {
      driveFiles.push({ source: 'sk', id: driveId, title, date });
      continue;
    }
    const format = GOOGLE_HOST.test(url.hostname) ? null : formatOfUrl(url);
    if (format) files.push({ source: 'sk', url: url.href, title, date, format });
  }
  return { files: uniqueByUrl(files), driveFiles: uniqueBy(driveFiles, ({ id }) => id) };
}

const MB_SEASON = /((?:19|20)\d{2})\s*-\s*(?:19|20)\d{2}\s+MWA Competition/i;

function mbPageHtml(json: string): string {
  const value: unknown = JSON.parse(json);
  const page: unknown = Array.isArray(value) ? value[0] : undefined;
  const content = isRecord(page) ? page.content : undefined;
  const rendered = isRecord(content) ? content.rendered : undefined;
  if (typeof rendered !== 'string') throw new Error('MWA competition results page has no rendered content');
  return rendered;
}

export function parseMbPage(json: string): ResultFile[] {
  const root = parseHtml(mbPageHtml(json));
  const files: ResultFile[] = [];
  for (const heading of root.querySelectorAll('h6')) {
    const seasonStart = Number(MB_SEASON.exec(cleanText(heading.text))?.[1] ?? NaN);
    const list = heading.nextElementSibling;
    if (!seasonStart || list?.tagName !== 'UL') continue;
    for (const meet of list.childNodes.filter(isElement).filter((node) => node.tagName === 'LI')) {
      const meetText = cleanText(meet.childNodes.filter((node) => !isElement(node) || node.tagName !== 'UL').map((node) => node.text).join(' '));
      const date = findDate(meetText, (month) => yearOf(meetText) ?? seasonYear(seasonStart)(month))?.date ?? null;
      for (const link of meet.querySelectorAll('a')) {
        const url = absoluteUrl(link.getAttribute('href') ?? '', 'https://mbweightlifting.wordpress.com/');
        if (!url) continue;
        const title = cleanText(link.text).replace(/^official results:\s*/i, '') || meetText;
        const driveId = driveFileId(url.href);
        const format = driveId ? 'pdf' : formatOfUrl(url);
        if (format) files.push({ source: 'mb', url: driveId ? driveDownloadUrl(driveId) : url.href, title, date, format });
      }
    }
  }
  return uniqueByUrl(files);
}

const ON_SEASON = /^((?:19|20)\d{2}) Ontario Competitions/i;

export function parseOnResults(html: string): ResultFile[] {
  const files: ResultFile[] = [];
  let year: number | null = null;
  for (const piece of linkStream(parseHtml(html))) {
    if (piece.kind === 'heading') {
      if (piece.text) year = Number(ON_SEASON.exec(piece.text)?.[1] ?? NaN) || null;
      continue;
    }
    if (year === null || !piece.text || /ranking/i.test(piece.text)) continue;
    const url = absoluteUrl(piece.href, ON_RESULTS_URL);
    if (!url) continue;
    const driveId = driveFileId(url.href);
    const format = driveId ? 'pdf' : formatOfUrl(url);
    if (!format) continue;
    const seasonOf = year;
    const { title, date } = dateAndTitle(piece.text, () => seasonOf);
    files.push({ source: 'on', url: driveId ? driveDownloadUrl(driveId) : url.href, title, date, format });
  }
  return uniqueByUrl(files);
}

const QC_MONTHS: Readonly<Record<string, number>> = {
  janv: 1,
  févr: 2,
  mars: 3,
  avr: 4,
  mai: 5,
  juin: 6,
  juil: 7,
  août: 8,
  sept: 9,
  oct: 10,
  nov: 11,
  déc: 12,
};
const QC_RESULTS = /r\s?[ée]sultat|resulat|\bresults?\b|sinclair|essais/i;
const QC_NOT_RESULTS = /liste|start ?(?:list|book)|horaire|schedule|r[èe]glement|regulation|records|meilleur|best athlete|classement|sanction|invitation|modalit|formulaire|\bplan\b/i;
const QC_LABEL_START = /r\s?[ée]sultat|resulat|\bresults?\b|liste|start ?list|horaire|schedule|classement|records|cahier|plan/gi;
const QC_LINK_ONLY = /^(?:ici|clickhere|iciclickhere|cliquezici|)$/;

function qcEventDate(event: HTMLElement): string | null {
  const [day = '', month = '', year = ''] = event.querySelectorAll('ul.event-date li').map((item) => cleanText(item.text).toLowerCase());
  const monthNumber = QC_MONTHS[month.replace(/\.$/, '')];
  return monthNumber ? isoDate(Number(year), monthNumber, Number(day)) : null;
}

function qcLabel(link: LinkInContext): string {
  const own = link.text.replace(/^[✓\s]+/, '');
  const ownLetters = own.toLowerCase().replace(/[^a-z]/g, '');
  if (!QC_LINK_ONLY.test(ownLetters)) return cleanText(own);
  const keywords = [...link.before.matchAll(QC_LABEL_START)];
  const lastKeyword = keywords[keywords.length - 1]?.index ?? 0;
  return link.before.slice(lastKeyword).replace(/[\s:/]+$/, '');
}

export function parseQcEvents(html: string): ResultFile[] {
  const files: ResultFile[] = [];
  for (const event of parseHtml(html).querySelectorAll('div.upcoming-events')) {
    const meet = cleanText(event.querySelector('h4')?.text ?? '');
    const details = event.querySelector('.event-details');
    if (!meet || !details) continue;
    const date = qcEventDate(event);
    const results = linksOf(linkStream(details)).flatMap((link) => {
      const label = qcLabel(link);
      const url = absoluteUrl(link.href, QC_EVENTS_URL);
      const format = url ? formatOfUrl(url) : null;
      if (!url || !format || !QC_RESULTS.test(label) || QC_NOT_RESULTS.test(label)) return [];
      return [{ url: url.href, label, format }];
    });
    const distinct = new Set(results.map(({ url }) => url)).size;
    for (const { url, label, format } of results) {
      files.push({ source: 'qc', url, title: distinct > 1 ? `${meet} - ${label}` : meet, date, format });
    }
  }
  return uniqueByUrl(files);
}

export function parseNsResults(csv: string): ResultFile[] {
  const [header = [], ...rows] = parseCsv(csv);
  const column = (pattern: RegExp) => header.findIndex((name) => pattern.test(name));
  const dateAt = column(/^date/i);
  const meetAt = column(/^meet$/i);
  const linkAt = column(/link/i);
  if (meetAt < 0 || linkAt < 0) throw new Error(`Nova Scotia results sheet has no Meet or link column (header: ${header.join(', ')})`);
  return uniqueByUrl(
    rows.flatMap((row) => {
      const id = driveFileId(row[linkAt] ?? '');
      const title = cleanText(row[meetAt] ?? '');
      const dateText = (row[dateAt] ?? '').trim();
      if (!id || !title) return [];
      const date = /^\d{4}-\d{2}-\d{2}$/.test(dateText) ? findDate(dateText, () => null)?.date ?? null : null;
      return [{ source: 'ns', url: driveDownloadUrl(id), title, date, format: 'pdf' }];
    }),
  );
}

const MASTERS_EVENT = /^canadian masters championships$/i;
const MASTERS_NOT_RESULTS = /team|ranking|best|grand master|points|medal|total scores/i;

export function parseMastersResults(html: string): ResultFile[] {
  const files = parseHtml(html)
    .querySelectorAll('table tbody tr')
    .flatMap((row) => {
      const [year = '', event = '', , , document = ''] = row.querySelectorAll('td').map((cell) => cleanText(cell.text));
      const url = absoluteUrl(row.querySelector('a')?.getAttribute('href') ?? '', MASTERS_RESULTS_URL);
      const format = url ? formatOfUrl(url) : null;
      if (!url || !format || !MASTERS_EVENT.test(event) || !/results/i.test(document) || MASTERS_NOT_RESULTS.test(document)) return [];
      return [{ source: 'masters' as const, url: url.href, title: `${year} ${event} - ${document}`, date: null, format }];
    });
  return uniqueByUrl(files);
}
