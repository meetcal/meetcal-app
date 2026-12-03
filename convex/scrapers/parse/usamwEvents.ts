import { MONTH_NUMBERS as MONTHS, pad2 as pad } from '../../lib/dates';
import { parseHtml } from '../lib/html';
import { countryTimeZone, usTerritoryTimeZone } from '../lib/countries';
import { stateCode, usTimeZone } from '../lib/states';

export const EVENTS_URL = 'https://usamasters.net/events';

export type UsamwEvent = {
  name: string;
  startDate: string;
  endDate: string;
  venueName: string;
  venueCity: string;
  venueState: string;
  /** Absent when neither the state nor the location names a zone. */
  timeZone?: string;
};

/**
 * The meet's time zone from its state and city (`lib/states.ts`), or the
 * country (or US territory) its state field or a part of its location names,
 * when that country keeps one clock (`lib/countries.ts`). Parts are split at
 * commas, line breaks and " - " ("Barcelona - SPAIN") and matched whole, so a
 * place merely containing a country's name ("Panama City Beach") is not read
 * as it. Undefined when nothing tells, including a country with several zones
 * (Canada, Mexico): the sync then keeps the zone stored, a new meet gets a
 * blank one, and the run warns.
 */
export function timeZoneFor(state: string, city = '', locationText = state): string | undefined {
  const zone = usTimeZone(state, city) ?? usTerritoryTimeZone(state);
  if (zone) return zone;
  const parts = locationText.split(/,|\n|\s-\s/);
  return countryTimeZone([state, ...parts], [city, ...parts].join(', '))?.zone ?? undefined;
}

const DATE = /^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:\s*-\s*(?:([A-Za-z]{3,9})\.?\s+)?(\d{1,2}))?(?:,\s*(\d{4}))?$/;

/**
 * "Sep 17-26, 2026", "July 31-Aug 08, 2028", "Dec 2, 2026", or "August 18-22"
 * with the year taken from the event's name ("2027 Elite Masters").
 */
export function parseDates(text: string, fallbackYear: number | null): { startDate: string; endDate: string } | null {
  const match = DATE.exec(text.trim());
  if (!match) return null;
  const [, startMonthName = '', startDay, endMonthName, endDay, yearText] = match;
  const startMonth = MONTHS[startMonthName.slice(0, 3).toLowerCase()];
  const endMonth = endMonthName ? MONTHS[endMonthName.slice(0, 3).toLowerCase()] : startMonth;
  const year = yearText ? Number(yearText) : fallbackYear;
  if (!startMonth || !endMonth || !year) return null;
  // A range that runs into January ends the next year.
  const endYear = endMonth < startMonth ? year + 1 : year;
  return {
    startDate: `${year}-${pad(startMonth)}-${pad(Number(startDay))}`,
    endDate: `${endYear}-${pad(endMonth)}-${pad(Number(endDay ?? startDay))}`,
  };
}

const UNKNOWN = 'TBD';
const MAX_ADDRESS_LINE_LENGTH = 60;

const VENUE_PLACES: ReadonlyMap<string, string> = new Map([['valley forge resort & casino', 'Valley Forge, PA']]);

const PAGE_LINK = /\b(?:live ?stream|loader|schedule|start ?list|sign[ -]?up|results?|website|refunds?|transfers?)\b|^hotels?$/i;
const NOTE = /[$:@!?*]|\bwww\.|\b(?:19|20)\d{2}\b|\b(?:add[ -]on|entry|entries|registration|register|fees?|qualif\w*|deadlines?|info|information|rules?|singlets?|medals?|tickets?|technical officials?|supertotal|click|book (?:a |your )?(?:hotel|room)s?|fly|flights?|shuttles?|travel|bring)\b/i;
const STREET = /^\d+\s/;
const ZIP = /\s+\d{5}(?:-\d{4})?$/;
const CITY = /^\p{Lu}[\p{L}.'’/-]*(?:\s(?:de|del|da|do|di|du|la|las|le|los|of|on|the|and|d['’]\p{Lu}[\p{L}.'’/-]*|\p{Lu}[\p{L}.'’/-]*))*$/u;
const COMMA_PLACE = /^[A-Z][\p{L}.' -]+,\s*[A-Z][\p{L}.' -]+$/u;
const PLACE_AND_COUNTRY = /^([^,]+)\s-\s([A-Za-z ]+)$/;

type Place = { venueCity: string; venueState: string };
type LocatedPlace = { place: Place; text: string; lines: string[] };

const isKnownCountry = (name: string) => countryTimeZone([name]) !== null;

export function parseLocation(text: string): Place | null {
  const parts = text.split(',').map((part) => part.trim().replace(ZIP, '')).filter(Boolean);
  const stateAt = parts.map((part) => stateCode(part) !== null).lastIndexOf(true);
  const hasState = stateAt > 0;
  const venueCity = parts[hasState ? stateAt - 1 : 0];
  const region = parts[hasState ? stateAt : 1];
  if (venueCity === undefined || region === undefined || !CITY.test(venueCity)) return null;
  const state = stateCode(region);
  if (state !== null) return { venueCity, venueState: state };
  return parts.slice(1).some(isKnownCountry) ? { venueCity, venueState: region } : null;
}

function parseUnlistedRegion(text: string): Place | null {
  if (!COMMA_PLACE.test(text)) return null;
  const [venueCity = '', venueState = ''] = text.split(',').map((part) => part.trim());
  return CITY.test(venueCity) ? { venueCity, venueState } : null;
}

function locate(text: string, place: Place | null): LocatedPlace | null {
  return place && { place, text, lines: [text] };
}

function locateOnOneLine(line: string): LocatedPlace | null {
  return locate(line, parseLocation(line) ?? parseUnlistedRegion(line));
}

function firstLocated(lines: string[], locateLine: (line: string, lineAbove: string | undefined) => LocatedPlace | null): LocatedPlace | null {
  for (const [i, line] of lines.entries()) {
    const located = locateLine(line, lines[i - 1]);
    if (located) return located;
  }
  return null;
}

function locateByVenue(line: string): LocatedPlace | null {
  const text = VENUE_PLACES.get(line.toLowerCase());
  const place = text === undefined ? null : parseLocation(text);
  return text === undefined || place === null ? null : { place, text, lines: [text] };
}

function locateByCountryLine(line: string, lineAbove: string | undefined): LocatedPlace | null {
  if (lineAbove === undefined || !isKnownCountry(line)) return null;
  const text = `${lineAbove}, ${line}`;
  const place = parseLocation(text);
  return place && { place, text, lines: [lineAbove, line] };
}

function locateByAreaAndCountry(line: string, lineAbove: string | undefined): LocatedPlace | null {
  const [, area = '', country = ''] = PLACE_AND_COUNTRY.exec(line) ?? [];
  if (!isKnownCountry(country)) return null;
  const venueState = country.trim().toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
  return lineAbove !== undefined && CITY.test(lineAbove)
    ? { place: { venueCity: lineAbove, venueState }, text: line, lines: [lineAbove, line] }
    : { place: { venueCity: area, venueState }, text: line, lines: [line] };
}

function locateInAddress(address: string[]): LocatedPlace | null {
  const [firstLine = ''] = address;
  return (
    firstLocated(address, locateByVenue) ??
    firstLocated(address, (line) => locate(line, parseLocation(line))) ??
    firstLocated(address, locateByCountryLine) ??
    firstLocated(address, locateByAreaAndCountry) ??
    locateOnOneLine(firstLine)
  );
}

const isNote = (line: string) => line.length > MAX_ADDRESS_LINE_LENGTH || PAGE_LINK.test(line) || NOTE.test(line);

function firstRunWithoutNotes(lines: string[]): string[] {
  const start = lines.findIndex((line) => !isNote(line));
  if (start === -1) return [];
  const rest = lines.slice(start);
  const end = rest.findIndex(isNote);
  return end === -1 ? rest : rest.slice(0, end);
}

function readVenue(location: string[], placeBesideName: LocatedPlace | null): Place & { venueName: string; timeZone?: string } {
  const address = firstRunWithoutNotes(location);
  const located = placeBesideName ?? locateInAddress(address);
  const isCity = (line: string) => parseLocation(line) !== null || located?.lines.includes(line);
  const venueName = address.find((line) => !isCity(line) && !STREET.test(line)) ?? UNKNOWN;
  if (!located) return { venueName, venueCity: UNKNOWN, venueState: UNKNOWN };
  const { place, text } = located;
  const timeZone = timeZoneFor(place.venueState, place.venueCity, text);
  return { venueName, ...place, ...(timeZone === undefined ? {} : { timeZone }) };
}

function nonBlankLines(paragraph: string | undefined): string[] {
  return (paragraph ?? '')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

export function parseUsamwEvents(html: string): UsamwEvent[] {
  const root = parseHtml(html.replace(/<br\s*\/?>/gi, '\n'));
  const events: UsamwEvent[] = [];
  for (const block of root.querySelectorAll('.kv-ee-event')) {
    const venue = nonBlankLines(block.querySelector('.kv-ee-venue p')?.text);
    const location = nonBlankLines(block.querySelector('.kv-ee-location p')?.text);
    const dateAt = venue.findIndex((line) => DATE.test(line));
    if (dateAt <= 0) continue;
    const head = venue.slice(0, dateAt).filter((line, i) => i === 0 || !PAGE_LINK.test(line));
    const placeAt = head.findIndex((line, i) => i > 0 && locateOnOneLine(line) !== null);
    const name = (placeAt === -1 ? head : head.slice(0, placeAt)).join(' ');
    if (/training camp|cruise/i.test(name)) continue;
    const dates = parseDates(venue[dateAt] ?? '', Number(/^(\d{4})\b/.exec(name)?.[1]) || null);
    if (!dates) continue;
    events.push({ name, ...dates, ...readVenue(location, locateOnOneLine(head[placeAt] ?? '')) });
  }
  return events;
}
