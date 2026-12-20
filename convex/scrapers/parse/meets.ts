import { isRecord, rowCount, itemAt } from '../../lib/json';
import { sport80EntriesUrlOf } from './entries';
import { isValidIsoDate } from '../../lib/validation';
import { countryTimeZone, isUnitedStates, usTerritoryTimeZone } from '../lib/countries';
import { stateCode, usTimeZone } from '../lib/states';
import { SPORT80_SITES } from '../../lib/sport80Sites';

const WIDGET = `${SPORT80_SITES.USAW.origin}/api/public/widget/data/new/1`;

export const WIDGET_PAGE_SIZE = 20;
export const MAX_WIDGET_PAGES = 25;

const LISTED_TITLES = [/\bWSO\b/i, /\bNationals?\b/i, /\bVirus Weightlifting\b/i];

export function listedMeetTitle(name: string): boolean {
  return LISTED_TITLES.some((pattern) => pattern.test(name));
}

export function widgetPageUrl(search: string, page: number): string {
  return `${WIDGET}?p=${page}&i=${WIDGET_PAGE_SIZE}&l=&d=10&f=&s=${encodeURIComponent(search)}`;
}

export type WidgetRow = { id: string | null; name: string; address: string | null; subtitle: string | null; isEvent: boolean; entriesUrl: string | null };

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

function listedEntriesUrl(actions: unknown, eventId: string | null): string | null {
  if (eventId === null || !Array.isArray(actions)) return null;
  for (const action of actions) {
    const url = isRecord(action) && typeof action.url === 'string' ? sport80EntriesUrlOf(action.url, eventId) : null;
    if (url !== null) return url;
  }
  return null;
}

export function readWidgetPage(body: unknown): { total: number; rows: WidgetRow[] } {
  if (!isRecord(body)) throw new Error('widget: response is not an object');
  const { total, data } = body;
  const count = rowCount(total);
  if (count === null) throw new Error(`widget: no match count (total ${JSON.stringify(total)})`);
  if (!Array.isArray(data)) throw new Error('widget: no data array');
  const rows = data.map((item: unknown, i): WidgetRow => {
    const row = isRecord(item) ? item : {};
    const name = (text(row.name) ?? '').trim();
    if (!name) throw new Error(`widget: row ${i} has no name`);
    const id = row.id === undefined || row.id === null ? null : String(row.id);
    return { id, name, address: text(row.address), subtitle: text(row.subtitle), isEvent: row.is_event !== false, entriesUrl: listedEntriesUrl(row.actions, id) };
  });
  return { total: count, rows };
}

export async function readAllWidgetPages(fetchPage: (page: number) => Promise<unknown>): Promise<WidgetRow[]> {
  const rows: WidgetRow[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (let page = 0; page < MAX_WIDGET_PAGES; page++) {
    const result = readWidgetPage(await fetchPage(page));
    total = result.total;
    for (const row of result.rows) {
      if (row.id !== null) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
      }
      rows.push(row);
    }
    if (rows.length >= total || result.rows.length < WIDGET_PAGE_SIZE) break;
  }
  if (rows.length < total) throw new Error(`widget: read ${rows.length} distinct meets of ${total} (${MAX_WIDGET_PAGES} pages of ${WIDGET_PAGE_SIZE} at most)`);
  return rows;
}

type ScrapedVenue = { venueName: string; venueStreet: string; venueCity: string; venueState: string; venueZip: string };

export type ScrapedMeet = Partial<ScrapedVenue> & {
  name: string;
  sourceId?: string;
  timeZone?: string;
  startDate: string;
  endDate: string;
  status: 'upcoming';
  federation: 'USAW';
};

type Address = { venueName: string; street: string; city: string; state: string; zip: string };

function venueAndStreet(parts: readonly string[]): { venueName: string; street: string } {
  if (parts.length === 0) return { venueName: '', street: '' };
  if (/^\d/.test(parts[0] ?? '')) return { venueName: '', street: parts.join(', ') };
  const rest = parts.slice(1);
  const streetAt = rest.findIndex((part) => /^\d/.test(part));
  if (streetAt <= 0) return { venueName: parts[0] ?? '', street: rest.join(', ') };
  return { venueName: [parts[0], ...rest.slice(0, streetAt)].join(', '), street: rest.slice(streetAt).join(', ') };
}

export function parseAddress(raw: string): Address {
  try {
    const address = raw.replace(/,\s*,/g, ',');
    const parts = address.split(', ');
    if (parts.length < 4) return { venueName: '', street: address, city: 'Unknown', state: 'Unknown', zip: 'Unknown' };
    const zip = parts[parts.length - 1] ?? '';
    const stateIndex = parts.findIndex((part) => part === 'United States of America');
    const state = (stateIndex > 0 ? parts[stateIndex - 1] : parts[parts.length - 2]) ?? '';
    const usStateAt = stateIndex > 0 ? stateIndex - 1 : stateCode(state) === null ? -1 : parts.length - 2;
    if (usStateAt >= 1) {
      const city = parts[usStateAt - 1] ?? '';
      return { ...venueAndStreet(parts.slice(0, usStateAt - 1)), city, state, zip };
    }
    let venueName = '';
    let street = '';
    let city = '';
    if (!/^\d/.test(parts[0] ?? '')) {
      venueName = parts[0] ?? '';
      if (parts.length >= 6) {
        street = parts[1] ?? '';
        if (/Suite|Unit|Apt|#/i.test(parts[2] ?? '')) {
          street += `, ${parts[2]}`;
          city = parts[3] ?? '';
        } else {
          city = parts[2] ?? '';
        }
      } else {
        street = parts[1] ?? '';
        city = parts[2] ?? '';
      }
    } else {
      street = parts[0] ?? '';
      city = parts[1] ?? '';
    }
    return { venueName, street, city, state, zip };
  } catch {
    return { venueName: '', street: raw, city: 'Unknown', state: 'Unknown', zip: 'Unknown' };
  }
}

const SLASH_DATE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;

function isoFromSlash(text: string): string | null {
  const match = SLASH_DATE.exec(text.trim());
  if (!match) return null;
  const iso = `${match[3]}-${itemAt(match, 1).padStart(2, '0')}-${itemAt(match, 2).padStart(2, '0')}`;
  return isValidIsoDate(iso) ? iso : null;
}

export function parseDateRange(range: string): { startDate: string; endDate: string } | null {
  const sides = range.replace(/\\\//g, '/').split(/\s+-\s+/);
  if (sides.length > 2) return null;
  const startDate = isoFromSlash(sides[0] ?? '');
  const endDate = sides.length === 2 ? isoFromSlash(sides[1] ?? '') : startDate;
  if (!startDate || !endDate || endDate < startDate) return null;
  return { startDate, endDate };
}

const UNSET_DATES = /^\s*(?:TBD|TBA)?\s*$/i;

export type TransformedMeets = {
  meets: ScrapedMeet[];
  rejected: string[];
  undated: string[];
  unknownZone: string[];
};

export function addressTimeZone(raw: string, state: string, city: string): { zone: string } | { problem: string } {
  const parts = raw.split(',').map((part) => part.trim()).filter(Boolean);
  if (!parts.some(isUnitedStates)) {
    let at = parts.length - 1;
    if (at > 0 && /\d/.test(parts[at] ?? '')) at -= 1;
    const country = at >= 0 ? countryTimeZone([parts[at] ?? ''], parts.slice(Math.max(0, at - 2), at).join(', ')) : null;
    if (country !== null) return country.zone === null ? { problem: `${country.country} spans several time zones` } : { zone: country.zone };
  }
  const zone = usTimeZone(state, city) ?? usTerritoryTimeZone(state);
  return zone === null ? { problem: `state ${JSON.stringify(state)}` } : { zone };
}

export function isAdaptiveListing(name: string): boolean {
  return name.toUpperCase().includes('ADAPTIVE');
}

export function transformMeets(rows: (Pick<WidgetRow, 'name' | 'address' | 'subtitle'> & { id?: string | null })[]): TransformedMeets {
  const result: TransformedMeets = { meets: [], rejected: [], undated: [], unknownZone: [] };
  for (const row of rows) {
    if (isAdaptiveListing(row.name)) continue;
    const source = row.id ? { sourceId: row.id } : {};
    if (row.subtitle === null) {
      result.rejected.push(`${row.name}: no dates`);
      continue;
    }
    const dates = parseDateRange(row.subtitle);
    if (!dates) {
      if (UNSET_DATES.test(row.subtitle)) result.undated.push(row.name);
      else result.rejected.push(`${row.name}: unreadable dates ${JSON.stringify(row.subtitle)}`);
      continue;
    }
    if (row.address === null || !row.address.trim()) {
      result.unknownZone.push(`${row.name}: no address`);
      result.meets.push({ name: row.name, ...source, ...dates, status: 'upcoming', federation: 'USAW' });
      continue;
    }
    const { venueName, street, city, state, zip } = parseAddress(row.address);
    const zone = addressTimeZone(row.address, state, city);
    const timeZone = 'zone' in zone ? zone.zone : null;
    if ('problem' in zone) result.unknownZone.push(`${row.name}: ${zone.problem}`);
    result.meets.push({
      name: row.name,
      ...source,
      venueName: venueName || row.name,
      venueStreet: street,
      venueCity: city,
      venueState: stateCode(state) ?? state,
      venueZip: zip,
      ...(timeZone === null ? {} : { timeZone }),
      ...dates,
      status: 'upcoming',
      federation: 'USAW',
    });
  }
  return result;
}

export function renamedMeetMessage(name: string, storedAs: string): string {
  return `another meet is named ${JSON.stringify(name)}, so this one was stored as ${JSON.stringify(storedAs)}; results and entries sent under the plain name still attach to the other meet (rename one by hand)`;
}
