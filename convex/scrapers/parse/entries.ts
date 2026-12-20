import { placeholderMemberId } from '../../lib/memberIds';
import { isRecord, kindOf, rowCount } from '../../lib/json';
import { SPORT80_SITES } from '../../lib/sport80Sites';

export const SPORT80 = SPORT80_SITES.USAW.origin;

const ENTRIES_PAGE = /\/public\/events\/(\d+)\/entries\/(\d+)/;

function entriesPage(pageUrl: string): { event: string; stage: string } {
  const match = ENTRIES_PAGE.exec(pageUrl);
  if (!match) throw new Error(`not a Sport80 entries page: ${pageUrl}`);
  return { event: match[1] ?? '', stage: match[2] ?? '' };
}

export function entriesEndpoint(pageUrl: string): string {
  const { event, stage } = entriesPage(pageUrl);
  return `${SPORT80}/api/public/events/datatable/${event}/entries/${stage}`;
}

export function meetPageUrl(eventId: string): string | null {
  return /^\d+$/.test(eventId) ? `${SPORT80}/public/events/${eventId}` : null;
}

export function canonicalEntriesUrl(pageUrl: string): string {
  const { event, stage } = entriesPage(pageUrl);
  return `${SPORT80}/public/events/${event}/entries/${stage}`;
}

export function entriesEventId(pageUrl: string): string {
  return entriesPage(pageUrl).event;
}

const MEET_PAGE_PATHS = [/^\/public\/events\/(\d+)\/?$/, /^\/public\/wizard\/e\/(\d+)\/?$/];

export function meetPageEventId(pathname: string): string | null {
  for (const path of MEET_PAGE_PATHS) {
    const match = path.exec(pathname);
    if (match?.[1]) return match[1];
  }
  return null;
}

export function sport80EntriesUrlOf(link: string, eventId: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(link);
  } catch {
    return null;
  }
  if (parsed.origin !== SPORT80) return null;
  const match = ENTRIES_PAGE.exec(parsed.pathname);
  return match?.[1] === eventId ? canonicalEntriesUrl(parsed.pathname) : null;
}

export function unstoredEntriesMessage(title: string, eventId: string, url: string): string {
  return (
    `the entries list ${JSON.stringify(title)} (Sport80 event ${eventId}) is no stored meet, so it was not stored. ` +
    `If Sport80 retitled a meet stored under another name, tie it to the event: npx convex run ingest:setMeetSourceId '{"name":"<stored name>","sourceId":"${eventId}"}'. ` +
    `If MeetCal does not list the meet, remove the target: npx convex run scrapers/entryTargets:remove '{"url":"${url}"}'`
  );
}

export function meetFromTitle(title: string): string {
  const trimmed = title.trim();
  return trimmed.endsWith(' - Members') ? trimmed.slice(0, -' - Members'.length) : trimmed;
}

export { placeholderMemberId } from '../../lib/memberIds';

export type EntryRow = {
  id?: unknown;
  member_id?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  weightlifting_age?: number | string | null;
  club?: string | null;
  gender?: string | null;
  weight_class?: string | null;
  entry_total?: number | string | null;
};

export type Entry = {
  memberId: string;
  name: string;
  age: number;
  club: string;
  gender: string;
  weightClass: string;
  entryTotal: number;
  meet: string;
  wso?: string;
};

export type EntriesTable = { title?: string; total?: number; data?: EntryRow[] };

export function readEntriesTable(body: unknown): EntriesTable {
  if (!isRecord(body)) throw new Error('entries: the response is not an object');
  const { title, total, data } = body;
  const count = rowCount(total);
  if (total !== undefined && total !== null && count === null) throw new Error(`entries: total is not a row count (${JSON.stringify(total)})`);
  if (data !== undefined && data !== null && !Array.isArray(data)) throw new Error('entries: data is not a list');
  const text = (row: Record<string, unknown>, i: number, field: string): string | null => {
    const value = row[field];
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string') throw new Error(`entries: row ${i}: ${field} is ${kindOf(value)}`);
    return value;
  };
  const scalar = (row: Record<string, unknown>, i: number, field: string): number | string | null => {
    const value = row[field];
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string' && typeof value !== 'number') throw new Error(`entries: row ${i}: ${field} is ${kindOf(value)}`);
    return value;
  };
  const rows = (data ?? []).map((item: unknown, i: number): EntryRow => {
    if (!isRecord(item)) throw new Error(`entries: row ${i} is not an object`);
    const memberId = scalar(item, i, 'member_id');
    const numberOrText = (field: string) => {
      const value = item[field];
      return typeof value === 'number' || typeof value === 'string' ? value : null;
    };
    return {
      ...('id' in item ? { id: item.id } : {}),
      member_id: memberId === null ? null : String(memberId),
      first_name: text(item, i, 'first_name'),
      last_name: text(item, i, 'last_name'),
      weightlifting_age: numberOrText('weightlifting_age'),
      club: text(item, i, 'club'),
      gender: text(item, i, 'gender'),
      weight_class: text(item, i, 'weight_class'),
      entry_total: numberOrText('entry_total'),
    };
  });
  return { ...(typeof title === 'string' ? { title } : {}), ...(count === null ? {} : { total: count }), ...(data ? { data: rows } : {}) };
}

function whole(value: number | string | null | undefined): number {
  const parsed = parseInt(String(value ?? '').trim(), 10);
  return Number.isNaN(parsed) ? 0 : parsed;
}

export function lastNameOf(raw: string | null | undefined): string {
  return (raw ?? '').replace(/\([^)]*\)?/g, '').split(/\s+/).filter(Boolean).join(' ');
}

export function entryFromRow(row: EntryRow, meet: string): Entry {
  const first = (row.first_name ?? '').trim();
  const last = lastNameOf(row.last_name);
  const name = `${first} ${last}`;
  const memberId = (row.member_id ?? '').trim();
  return {
    memberId: memberId || placeholderMemberId(name),
    name,
    age: whole(row.weightlifting_age),
    club: (row.club ?? '').trim(),
    gender: (row.gender ?? '').trim(),
    weightClass: (row.weight_class ?? '').trim(),
    entryTotal: whole(row.entry_total),
    meet,
  };
}
