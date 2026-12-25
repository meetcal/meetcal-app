import { MONTH_NUMBERS as MONTHS, pad2 as pad, YEAR_NAMED } from '../../lib/dates';
import { canonicalMeetDate } from '../../lib/validation';
import { parseHtml } from '../lib/html';
import { countryTimeZone, usTerritoryTimeZone } from '../lib/countries';
import { stateCode, usTimeZone } from '../lib/states';
import { squash } from '../../lib/normalize';

export const EVENTS_URL = 'https://usamasters.net/events';

export type UsamwEvent = {
  name: string;
  startDate: string;
  endDate: string;
  venueName: string;
  venueCity: string;
  venueState: string;
  timeZone?: string;
};
export type UndatedEvent = { name: string; year?: number };

export function timeZoneFor(state: string, city = '', locationText = state): string | undefined {
  const zone = usTimeZone(state, city) ?? usTerritoryTimeZone(state);
  if (zone) return zone;
  const parts = locationText.split(/,|\n|\s-\s/);
  return countryTimeZone([state, ...parts], [city, ...parts].join(', '))?.zone ?? undefined;
}

const DATE = /^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:\s*-\s*(?:([A-Za-z]{3,9})\.?\s+)?(\d{1,2}))?(?:,\s*(\d{4}))?$/;

export function parseDates(text: string, fallbackYear: number | null): { startDate: string; endDate: string } | null {
  const match = DATE.exec(text.trim());
  if (!match) return null;
  const [, startMonthName = '', startDay, endMonthName, endDay, yearText] = match;
  const startMonth = MONTHS[startMonthName.slice(0, 3).toLowerCase()];
  const endMonth = endMonthName ? MONTHS[endMonthName.slice(0, 3).toLowerCase()] : startMonth;
  const year = yearText ? Number(yearText) : fallbackYear;
  if (!startMonth || !endMonth || !year) return null;
  const endYear = endMonth < startMonth ? year + 1 : year;
  const startDate = canonicalMeetDate(`${year}-${pad(startMonth)}-${pad(Number(startDay))}`);
  const endDate = canonicalMeetDate(`${endYear}-${pad(endMonth)}-${pad(Number(endDay ?? startDay))}`);
  return startDate !== null && endDate !== null ? { startDate, endDate } : null;
}

const MONTH = `(?:${Object.keys(MONTHS).join('|')})[a-z]*`;
const UNREAD_DATE = new RegExp(`\\b${MONTH}\\.?\\s+\\d|\\b\\d{1,2}\\w*\\s+${MONTH}\\b|\\bTB[AD]\\b`, 'i');
const MONTH_NAME = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const WEEKDAY = '(?:mon|tue|tues|wed|wednes|thu|thur|thurs|fri|sat|satur|sun)(?:day)?';
const DATE_WORD = `(?:${MONTH_NAME}|${WEEKDAY}|\\d{1,2}(?:st|nd|rd|th)?|\\d{4}|dates?|to|through|till|until|and|tb[acd]|tentative)\\b`;
const DATE_PUNCTUATION = '[\\s,.:;&*!()/–—-]';
const ONLY_A_DATE = new RegExp(`^(?!${DATE_PUNCTUATION}*(?:to|through|till|until)\\b)(?:${DATE_WORD}|${DATE_PUNCTUATION})+$`, 'i');

const UNKNOWN = 'TBD';
const MAX_ADDRESS_LINE_LENGTH = 60;

const VENUE_PLACES: ReadonlyMap<string, string> = new Map([['valley forge resort & casino', 'Valley Forge, PA']]);

const PAGE_LINK = /\b(?:live ?stream|loader|schedules?|start ?lists?|sign[ -]?up|web ?site|event (?:page|site)|hotel (?:link|block|map|reservations?)|cancellations?|policy|policies|gallery|directions|parking|deadlift event|team scores|weigh[ -]?in(?: times)?|(?:non-?)?refund(?:s|able)?|(?:non-?)?transfer(?:s|able)?|hosted by)\b|\bresults?(?:$|\s*\(|\s+(?:here|pdf|page|link|day|men|women)\b)|^(?:host )?hotels?$|^photos?$/i;
const NOTE = /[$:@!?*]|\bwww\.|\w\.(?:com|net|org)\b|\b(?:add[ -]on|entry|entries|registration|register|fees?|qualif\w*|deadlines?|info|information|rules?|singlets?|medals?|tickets?|technical officials?|supertotal|click|book (?:a |your )?(?:hotel|room)s?|fly|flights?|shuttles?|travel (?:info\w*|advice|guide|to|from)|bring|pickup|open to|near|coming soon|this is|selection process|to be (?:announced|determined))\b|\bairport\s*,|^(?:wo)?men\s*,|^(?:(?:location|venue) )?(?:tba|tbd)$/i;
const STREET = /^\d+\s.*\b(?:st|street|rd|road|ave|avenue|blvd|boulevard|dr|drive|ln|lane|way|pkwy|parkway|hwy|highway|ct|court|cir|circle|pl|place|sq|square|pike)\b/i;
const VENUE_WORD = /\b(?:hall(?! in )|gym|gymnasium|arena|cent(?:er|re)|palace|resort|casino|hotel|expo|stadium|facility|plaza|club|school|university|college|fitness)\b/i;
const ZIP = /\s+\d{5}(?:-\d{4})?$/;
const REGION_CODE = /^[A-Z]{2,3}$/;
const CITY = /^[^\d,]+$/;
const POSTAL_CODE_FIRST = /^\d{5}\s+/;
const TRAILING_ASIDE = /\s*\([^)]*\)$/;
const COMMA_PLACE = /^\p{Lu}[\p{L}.' -]+,\s*\p{Lu}[\p{L}.' -]+$/u;
const PLACE_AND_COUNTRY = /^([^,]+)\s[-–—]\s([A-Za-z ]+)$/;

type Place = { venueCity: string; venueState: string };
type LocatedPlace = { place: Place; text: string; lines: string[] };

const VENUE_IN_CITY = new RegExp(`${VENUE_WORD.source}$|\\S\\s+${VENUE_WORD.source}\\s+\\S`, 'i');
const LONG_NUMBER = /\d{4}/;

const isTown = (line: string) => CITY.test(line) && !VENUE_WORD.test(line);
const isKnownCountry = (name: string) => countryTimeZone([name]) !== null;

function placeParts(text: string): string[] {
  return text
    .split(',')
    .map((part, i) => (i === 0 ? part.trim().replace(POSTAL_CODE_FIRST, '') : part.trim().replace(TRAILING_ASIDE, '').replace(ZIP, '')))
    .filter(Boolean);
}

export function parseLocation(text: string): Place | null {
  const parts = placeParts(text);
  const stateAt = parts.map((part) => stateCode(part) !== null).lastIndexOf(true);
  const beforeCity = parts.slice(0, Math.max(0, stateAt - 1));
  const isCountryCode = beforeCity.length > 0 && !ZIP.test(text) && REGION_CODE.test(parts[stateAt - 1] ?? '');
  const hasState = stateAt > 0 && !isCountryCode;
  const venueCity = parts[hasState ? stateAt - 1 : 0];
  const region = parts[hasState ? stateAt : 1];
  if (venueCity === undefined || region === undefined || !CITY.test(venueCity)) return null;
  const state = stateCode(region);
  if (state !== null) return VENUE_IN_CITY.test(venueCity) ? null : { venueCity, venueState: state };
  if (VENUE_WORD.test(venueCity)) return null;
  return isCountryCode || parts.slice(1).some(isKnownCountry) ? { venueCity, venueState: region } : null;
}

function parseUnlistedRegion(text: string): Place | null {
  if (!COMMA_PLACE.test(text)) return null;
  const [venueCity = '', venueState = ''] = text.split(',').map((part) => part.trim());
  return isTown(venueCity) ? { venueCity, venueState } : null;
}

function locate(text: string, place: Place | null): LocatedPlace | null {
  return place && { place, text, lines: [text] };
}

function locateOnOneLine(line: string): LocatedPlace | null {
  return locate(line, parseLocation(line) ?? parseUnlistedRegion(line));
}

function firstLocated(lines: string[], locateLine: (line: string, linesAbove: string[]) => LocatedPlace | null): LocatedPlace | null {
  for (const [i, line] of lines.entries()) {
    const located = locateLine(line, lines.slice(0, i));
    if (located) return located;
  }
  return null;
}

const nameBeforeComma = (line: string) => (line.split(',')[0] ?? '').trim();
const isKnownVenue = (line: string) => VENUE_PLACES.has(nameBeforeComma(line).toLowerCase());

function locateByVenue(line: string): LocatedPlace | null {
  const text = VENUE_PLACES.get(nameBeforeComma(line).toLowerCase());
  return text === undefined ? null : locate(text, parseLocation(text));
}

function locateByRegion(line: string): LocatedPlace | null {
  return locate(line, parseLocation(line));
}

function onlyTown(lines: string[]): { town: string | undefined; isAmbiguous: boolean } {
  const towns = lines.filter(isTown);
  return { town: towns[0], isAmbiguous: towns.length > 1 };
}

function locateByCountryLine(line: string, linesAbove: string[]): LocatedPlace | null {
  const { town, isAmbiguous } = onlyTown(linesAbove);
  if (town === undefined || isAmbiguous || !isKnownCountry(line)) return null;
  return { place: { venueCity: town, venueState: line }, text: line, lines: [town, line] };
}

function countryOfArea(line: string): { area: string; country: string } | null {
  const [, area = '', country = ''] = PLACE_AND_COUNTRY.exec(line) ?? [];
  return isKnownCountry(country) ? { area, country: country.trim().toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()) } : null;
}

function locateByAreaAndCountry(line: string, linesAbove: string[]): LocatedPlace | null {
  const found = countryOfArea(line);
  const { town, isAmbiguous } = onlyTown(linesAbove);
  if (!found || isAmbiguous) return null;
  const venueCity = town ?? found.area;
  if (VENUE_WORD.test(venueCity)) return null;
  return { place: { venueCity, venueState: found.country }, text: line, lines: town === undefined ? [line] : [town, line] };
}

function locateByCountryBelow(address: string[]): LocatedPlace | null {
  return firstLocated(address, locateByCountryLine) ?? firstLocated(address, locateByAreaAndCountry);
}

function locateByZip(line: string): LocatedPlace | null {
  return ZIP.test(line) ? locateByRegion(line) : null;
}

function isAbroadBelowTown({ place, text }: LocatedPlace, address: string[]): boolean {
  return stateCode(place.venueState) === null && address.slice(0, address.indexOf(text)).some(isTown);
}

function locateInAddress(address: string[]): LocatedPlace | null {
  const [firstLine = ''] = address;
  const listedFirst = locateByRegion(firstLine);
  if (listedFirst) return listedFirst;
  const listedLater = firstLocated(address, locateByRegion);
  if (listedLater && isAbroadBelowTown(listedLater, address)) return null;
  const unlistedFirst = locate(firstLine, parseUnlistedRegion(firstLine));
  if (listedLater && unlistedFirst) return null;
  return (
    firstLocated(address, locateByZip) ??
    firstLocated(address, locateByVenue) ??
    (unlistedFirst ? null : locateByCountryBelow(address.slice(0, 2))) ??
    listedLater ??
    unlistedFirst ??
    locateByCountryBelow(address)
  );
}

const hasYear = (line: string) => YEAR_NAMED.test(line) && !STREET.test(line) && !ZIP.test(line);
const isNote = (line: string) => line.length > MAX_ADDRESS_LINE_LENGTH || PAGE_LINK.test(line) || NOTE.test(line) || hasYear(line);

function firstRunWithoutNotes(lines: string[]): string[] {
  const start = lines.findIndex((line) => !isNote(line));
  if (start === -1) return [];
  const rest = lines.slice(start);
  const end = rest.findIndex(isNote);
  return end === -1 ? rest : rest.slice(0, end);
}

function endsWithStateOrCountry(line: string): boolean {
  const words = line.replace(ZIP, '').split(' ');
  const endings = [words.slice(-1), words.slice(-2)].map((ending) => ending.join(' '));
  return endings.some((ending) => isKnownCountry(ending) || (stateCode(ending) !== null && /^[A-Z]/.test(ending)));
}

function venueBeforeCity(line: string): string | undefined {
  const [venue = '', ...rest] = placeParts(line);
  return rest.length > 1 && VENUE_WORD.test(venue) && parseLocation(line) !== null ? venue : undefined;
}

function chooseVenue(candidates: string[], isCityFirst: boolean, isPlaceKnown: boolean): string | undefined {
  const [first, ...others] = candidates;
  if (isCityFirst || (isPlaceKnown && others.length === 0)) return first;
  return candidates.find((line) => VENUE_WORD.test(line));
}

function readVenueName(address: string[], located: LocatedPlace | null): string {
  const isLocated = (line: string) => located !== null && (located.lines.includes(line) || line === located.place.venueCity);
  const isPlace = (line: string) => isLocated(line) || parseLocation(line) !== null || isKnownCountry(line) || countryOfArea(line) !== null;
  const isUnreadPlace = (line: string) => located === null && (line.includes(',') || endsWithStateOrCountry(line));
  const candidates = address.filter((line) => !isPlace(line) && !isUnreadPlace(line) && !STREET.test(line) && !LONG_NUMBER.test(line));
  const isCityFirst = isLocated(address[0] ?? '');
  const venueLine = chooseVenue(candidates, isCityFirst, located !== null);
  if (venueLine !== undefined) return isKnownVenue(venueLine) ? nameBeforeComma(venueLine) : venueLine;
  return address.map(venueBeforeCity).find((venue) => venue !== undefined) ?? UNKNOWN;
}

function readVenue(location: string[], placeBesideName: LocatedPlace | null): Place & { venueName: string; timeZone?: string } {
  const address = firstRunWithoutNotes(location);
  const located = placeBesideName ?? locateInAddress(address);
  const venueName = readVenueName(address, located);
  if (!located) return { venueName, venueCity: UNKNOWN, venueState: UNKNOWN };
  const { place, text } = located;
  const timeZone = timeZoneFor(place.venueState, place.venueCity, [text, ...address].join('\n'));
  return { venueName, ...place, ...(timeZone === undefined ? {} : { timeZone }) };
}

function nonBlankLines(paragraph: string | undefined): string[] {
  return (paragraph ?? '')
    .split('\n')
    .map(squash)
    .filter(Boolean);
}

function dateLineOf(venue: string[]): number {
  const dated = venue.findIndex((line) => DATE.test(line));
  if (dated !== -1) return dated;
  const belowName = venue.findIndex((line, i) => i > 0 && (UNREAD_DATE.test(line) || isNote(line)));
  return belowName === -1 ? venue.length : belowName;
}

function undatedEvent(name: string, belowName: string): UndatedEvent {
  const year = !YEAR_NAMED.test(name) && ONLY_A_DATE.test(belowName) ? YEAR_NAMED.exec(belowName)?.[0] : undefined;
  return { name, ...(year === undefined ? {} : { year: Number(year) }) };
}

export function parseUsamwEvents(html: string): { events: UsamwEvent[]; undated: UndatedEvent[] } {
  const root = parseHtml(html.replace(/<br\s*\/?>/gi, '\n'));
  const events: UsamwEvent[] = [];
  const undated: UndatedEvent[] = [];
  for (const block of root.querySelectorAll('.kv-ee-event')) {
    const venue = nonBlankLines(block.querySelector('.kv-ee-venue p')?.text);
    const location = nonBlankLines(block.querySelector('.kv-ee-location p')?.text);
    const dateAt = dateLineOf(venue);
    if (dateAt === 0) continue;
    const head = venue.slice(0, dateAt).filter((line, i) => i === 0 || !PAGE_LINK.test(line));
    const placeAt = head.findIndex((line, i) => i > 0 && !isNote(line) && COMMA_PLACE.test(line));
    const name = (placeAt === -1 ? head : head.slice(0, placeAt)).join(' ');
    if (/training camp|cruise/i.test(name)) continue;
    const dateLine = venue[dateAt] ?? '';
    const dates = parseDates(dateLine, Number(/^(\d{4})\b/.exec(name)?.[1]) || null);
    if (dates) events.push({ name, ...dates, ...readVenue(location, locateOnOneLine(head[placeAt] ?? '')) });
    else undated.push(undatedEvent(name, dateLine));
  }
  return { events, undated };
}
