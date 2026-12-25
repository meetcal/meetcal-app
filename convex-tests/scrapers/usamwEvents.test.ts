import { readFileSync } from 'fs';
import { join } from 'path';
import { parseDates, parseLocation, parseUsamwEvents, timeZoneFor } from '../../convex/scrapers/parse/usamwEvents';
import { usamwEventFailures } from '../../convex/scrapers/usamwEvents';
import { itemAt } from '../../convex/lib/json';

const AMERICAN_MASTERS_20261202 = readFileSync(join(__dirname, 'fixtures/usamw-american-masters-20261202.html'), 'utf8');

type VenueCase = [name: string, location: string, venue: { venueName: string; venueCity: string; venueState: string; timeZone?: string }];
const VALLEY_FORGE = { venueName: 'Valley Forge Resort & Casino', venueCity: 'Valley Forge', venueState: 'PA', timeZone: 'America/New_York' };

const block = (venue: string, location: string) =>
  `<div class="kv-ee-row kv-ee-event"><div class="kv-ee-venue"><p>${venue}<span style="display:none;"></span></p></div><div class="kv-ee-location"><p>${location}</p></div></div>`;

const listedOn = (html: string) => parseUsamwEvents(html).events;

describe('USA Masters events (usamasters.net)', () => {
  it('parses date ranges, across months and with the year from the name', () => {
    expect(parseDates('Sep 17-26, 2026', null)).toEqual({ startDate: '2026-09-17', endDate: '2026-09-26' });
    expect(parseDates('July 31-Aug 08, 2028', null)).toEqual({ startDate: '2028-07-31', endDate: '2028-08-08' });
    expect(parseDates('Dec 30-Jan 2, 2026', null)).toEqual({ startDate: '2026-12-30', endDate: '2027-01-02' });
    expect(parseDates('August 18-22', 2027)).toEqual({ startDate: '2027-08-18', endDate: '2027-08-22' });
    expect(parseDates('August 18-22', null)).toBeNull();
    expect(parseDates('Qualifying Totals', 2027)).toBeNull();
    expect(parseDates('Feb 30, 2028', null)).toBeNull();
    expect(parseDates('Feb 26-30, 2028', null)).toBeNull();
  });

  it('reads locations and time zones', () => {
    expect(parseLocation('Valley Forge, PA')).toEqual({ venueCity: 'Valley Forge', venueState: 'PA' });
    expect(parseLocation('Little Rock, Arkansas')).toEqual({ venueCity: 'Little Rock', venueState: 'AR' });
    expect(parseLocation('Kansai, Japan')).toEqual({ venueCity: 'Kansai', venueState: 'Japan' });
    expect(parseLocation('Memphis, TN 38120')).toEqual({ venueCity: 'Memphis', venueState: 'TN' });
    expect(parseLocation('Agricenter, 7777 Walnut Grove Rd, Memphis, TN 38120')).toEqual({ venueCity: 'Memphis', venueState: 'TN' });
    expect(parseLocation("Coeur d'Alene, ID")).toEqual({ venueCity: "Coeur d'Alene", venueState: 'ID' });
    expect(parseLocation('Las Palmas, Canary Islands, Spain')).toEqual({ venueCity: 'Las Palmas', venueState: 'Canary Islands' });
    expect(parseLocation('Athletic Hall, Washington, DC')).toEqual({ venueCity: 'Washington', venueState: 'DC' });
    expect(parseLocation('Javits Center, New York, NY')).toEqual({ venueCity: 'New York', venueState: 'NY' });
    expect(parseLocation('Dallas/Fort Worth, TX')).toEqual({ venueCity: 'Dallas/Fort Worth', venueState: 'TX' });
    expect(timeZoneFor('TN')).toBe('America/Chicago');
    expect(timeZoneFor('Greece')).toBe('Europe/Athens');
    expect(timeZoneFor('PA')).toBe('America/New_York');
    expect(timeZoneFor('TN', 'Knoxville')).toBe('America/New_York');
    expect(timeZoneFor('Barcelona', 'Barcelona', 'Barcelona - SPAIN')).toBe('Europe/Madrid');
    expect(timeZoneFor('TBD', 'TBD', 'TBD')).toBeUndefined();
  });

  it('reads each event block, skipping training camps', () => {
    const html = [
      block('2026 IMWA World Masters<br>Athens, Greece<br>Sep 17-26, 2026<br><br>Adaptive Info: someone', '<br><br>**Participating athletes will be REQUIRED to wear an appropriate singlet which meets all IMWA standards.'),
      block('USA Masters Training Camp<br>Oct 2-3, 2026', 'Port Charlotte, FL'),
      block('2026 Howard Cohen<br>American Masters<br><br>Dec 2-6, 2026<br><br>Book Hotel here', 'Valley Forge, PA<br><br>Valley Forge Resort &amp; Casino<br><br>Registration fees per lifter<br>$ 169.00'),
      block('2027 Elite Masters<br><br>August 18-22', 'Savannah, GA<br>Olympic Legacy Facility'),
      block('2028 IMWA World Masters<br><br>July 31-Aug 08, 2028', 'Corbera de Llobregat<br>Barcelona - SPAIN'),
      block('2027 Masters Open<br>Mar 3, 2027', ''),
    ].join('');
    expect(listedOn(html)).toEqual([
      { name: '2026 IMWA World Masters', startDate: '2026-09-17', endDate: '2026-09-26', venueName: 'TBD', venueCity: 'Athens', venueState: 'Greece', timeZone: 'Europe/Athens' },
      { name: '2026 Howard Cohen American Masters', startDate: '2026-12-02', endDate: '2026-12-06', venueName: 'Valley Forge Resort & Casino', venueCity: 'Valley Forge', venueState: 'PA', timeZone: 'America/New_York' },
      { name: '2027 Elite Masters', startDate: '2027-08-18', endDate: '2027-08-22', venueName: 'Olympic Legacy Facility', venueCity: 'Savannah', venueState: 'GA', timeZone: 'America/New_York' },
      { name: '2028 IMWA World Masters', startDate: '2028-07-31', endDate: '2028-08-08', venueName: 'TBD', venueCity: 'Corbera de Llobregat', venueState: 'Spain', timeZone: 'Europe/Madrid' },
      { name: '2027 Masters Open', startDate: '2027-03-03', endDate: '2027-03-03', venueName: 'TBD', venueCity: 'TBD', venueState: 'TBD' },
    ]);
  });

  it.each([
    ['an impossible date', '2027 A Masters<br>Feb 30, 2027', { name: '2027 A Masters' }],
    ['an impossible date with the only year', 'A Masters<br>LIVESTREAM<br>Feb 30, 2027', { name: 'A Masters', year: 2027 }],
    ['a date with no year', 'A Masters<br>April 21-25<br>Hotels', { name: 'A Masters' }],
    ['dates in words, below a name on two lines', 'River City<br>A Masters<br>April 21st to 25th, 2027<br>Hotels', { name: 'River City A Masters', year: 2027 }],
    ['the day before the month', 'A Masters<br>21-25 April<br>Hotels', { name: 'A Masters' }],
    ['dates to be announced', 'A Masters<br>Dates TBD<br>Hotels', { name: 'A Masters' }],
    ['no date, above a note', 'A Masters<br>Registration opens soon', { name: 'A Masters' }],
    ['no date, above a note that names years', 'A Masters<br>Qualification period is from May 28, 2026 to Mayo 31, 2027.', { name: 'A Masters' }],
    ['no date, above a note that starts with one', 'A Masters<br>May 28, 2026 registration opens', { name: 'A Masters' }],
    ['the day and year of a date in words', 'A Masters<br>21-25 April 2027<br>Hotels', { name: 'A Masters', year: 2027 }],
    ['no date, above a deadline', 'A Masters<br>Registration deadline June 15, 2026', { name: 'A Masters' }],
    ['no date, above a note that starts with one and has no known note word', 'A Masters<br>May 28, 2026 early bird ends', { name: 'A Masters' }],
    ['a date with a footnote mark', 'A Masters<br>October 9-10, 2027*', { name: 'A Masters', year: 2027 }],
    ['spaces between the days before the month', 'A Masters<br>9 - 10 October 2027', { name: 'A Masters', year: 2027 }],
    ['a weekday', 'A Masters<br>Saturday, April 21, 2027', { name: 'A Masters', year: 2027 }],
    ['a label before the date', 'A Masters<br>Dates: April 21-25, 2027', { name: 'A Masters', year: 2027 }],
    ['an aside after the date', 'A Masters<br>April 21st - 25th, 2027 (tentative)', { name: 'A Masters', year: 2027 }],
    ['no date, above a deadline in brackets', 'A Masters<br>June 15, 2026 (entry deadline)', { name: 'A Masters' }],
    ['no date, above a period in brackets', 'A Masters<br>May 28, 2026 - May 31, 2027 (qualification period)', { name: 'A Masters' }],
    ['no date, above the end of a period', 'A Masters<br>Until May 28, 2026', { name: 'A Masters' }],
    ['no date, above the end of a period in brackets', 'A Masters<br>(Until May 28, 2026)', { name: 'A Masters' }],
    ['no date, above a word that starts like a month', 'A Masters<br>Juniors 2026', { name: 'A Masters' }],
    ['a full weekday and an abbreviated month', 'A Masters<br>Thursday, Sept. 9 to Sat. Sept. 11, 2027', { name: 'A Masters', year: 2027 }],
    ['a short weekday and one label', 'A Masters<br>Date: Sat, April 24, 2027', { name: 'A Masters', year: 2027 }],
    ['days split by a slash, not yet settled', 'A Masters<br>April 21/25, 2027; tentative', { name: 'A Masters', year: 2027 }],
  ])('returns an event with %s as undated, beside the dated ones', (_case, venue, undated) => {
    const html = [block(venue, 'Reno, NV'), block('2027 B Masters<br>Mar 3, 2027', 'Reno, NV'), block('Training Camp<br>Feb 30, 2027', 'Reno, NV'), block('', '')].join('');
    expect(parseUsamwEvents(html)).toEqual({ events: [expect.objectContaining({ name: '2027 B Masters' })], undated: [undated] });
  });

  it('reads no city or state from a line that is not a place', () => {
    for (const line of ['Valley Forge Resort & Casino', 'NO REFUNDS or Entry transfers!', 'Qualifying Period Jan 15-Dec 15, 2026.', 'RESULTS', '']) {
      expect([line, parseLocation(line)]).toEqual([line, null]);
    }
  });

  it('reads the American Masters from the page of December 2, 2026, whose location is a venue followed by policies and links', () => {
    expect(listedOn(AMERICAN_MASTERS_20261202)).toEqual([
      {
        name: '2026 Howard Cohen American Masters',
        startDate: '2026-12-02',
        endDate: '2026-12-06',
        venueName: 'Valley Forge Resort & Casino',
        venueCity: 'Valley Forge',
        venueState: 'PA',
        timeZone: 'America/New_York',
      },
    ]);
  });

  it('reads a venue, street and city in that order, followed by a website link', () => {
    const html = block('2027 National Masters<br><br>April 21-25, 2027<br><br><a>Hotels</a>', 'Agricenter Int. Expo<br>7777 Walnut Grove Rd<br>Memphis, TN 38120<br><br><a>AgriCenter Website</a>');
    expect(listedOn(html)).toEqual([
      { name: '2027 National Masters', startDate: '2027-04-21', endDate: '2027-04-25', venueName: 'Agricenter Int. Expo', venueCity: 'Memphis', venueState: 'TN', timeZone: 'America/Chicago' },
    ]);
  });

  it('reads no place from qualifying notes', () => {
    const html = block(
      'IMWA World and World Masters Games<br><br>May 17-26, 2027<br><br>Qualifying Totals',
      'Qualifying Period Jan 15-Dec 15, 2026.<br>Qualifying Events for USAMW athletes:2026 USA Masters Nationals (Little Rock), 2026 Pan Am Masters (El Salvador), 2026 Worlds (Athens)<br><br>USAM Singlets Rule: Athletes from the USA are required to wear an appropriate singlet.',
    );
    expect(listedOn(html)).toEqual([
      { name: 'IMWA World and World Masters Games', startDate: '2027-05-17', endDate: '2027-05-26', venueName: 'TBD', venueCity: 'TBD', venueState: 'TBD' },
    ]);
  });

  it.each<VenueCase>([
    ['a venue with no city', 'Crowne Plaza<br>RESULTS', { venueName: 'Crowne Plaza', venueCity: 'TBD', venueState: 'TBD' }],
    ['a city with only notes after it', 'Baton Rouge, LA<br>Registration fees per lifter<br>Bring a towel', { venueName: 'TBD', venueCity: 'Baton Rouge', venueState: 'LA', timeZone: 'America/Chicago' }],
    ['notes before the address', 'NO REFUNDS or Entry transfers!<br>Crowne Plaza<br>Baton Rouge, LA', { venueName: 'Crowne Plaza', venueCity: 'Baton Rouge', venueState: 'LA', timeZone: 'America/Chicago' }],
    ['nothing after a note as part of the address', 'Crowne Plaza<br>RESULTS<br>Baton Rouge, LA', { venueName: 'Crowne Plaza', venueCity: 'TBD', venueState: 'TBD' }],
    ...['Fly Into Newark, NJ', 'Philadelphia Airport, PA', 'Bring Photo, ID'].flatMap((advice): VenueCase[] => [
      [`a known venue followed by "${advice}"`, `Valley Forge Resort &amp; Casino<br>${advice}`, VALLEY_FORGE],
      [`a known venue followed by results and "${advice}"`, `Valley Forge Resort &amp; Casino<br>RESULTS<br>${advice}`, VALLEY_FORGE],
    ]),
    ['only travel advice', 'Fly into Philadelphia, PA', { venueName: 'TBD', venueCity: 'TBD', venueState: 'TBD' }],
    ['a list of words that is not a place', 'Open to Men, Women', { venueName: 'TBD', venueCity: 'TBD', venueState: 'TBD' }],
    ['a city and country before an area and country', 'Kansai, Japan<br>Himeji Gym<br>Hyogo - Japan', { venueName: 'Himeji Gym', venueCity: 'Kansai', venueState: 'Japan', timeZone: 'Asia/Tokyo' }],
    ['a street above an area and country', 'Sports Palace<br>12 Main Street<br>Barcelona - Spain', { venueName: 'Sports Palace', venueCity: 'Barcelona', venueState: 'Spain', timeZone: 'Europe/Madrid' }],
    ['a country on its own line', 'Athens<br>Greece', { venueName: 'TBD', venueCity: 'Athens', venueState: 'Greece', timeZone: 'Europe/Athens' }],
    ['a country below a city and region', 'Kansai, Osaka<br>Japan', { venueName: 'TBD', venueCity: 'Kansai', venueState: 'Osaka', timeZone: 'Asia/Tokyo' }],
    ['a city in lower case', 'savannah, GA<br>Civic Center', { venueName: 'Civic Center', venueCity: 'savannah', venueState: 'GA', timeZone: 'America/New_York' }],
    ['a city with a lower-case word', 'Frankfurt am Main, Germany<br>Festhalle', { venueName: 'Festhalle', venueCity: 'Frankfurt am Main', venueState: 'Germany', timeZone: 'Europe/Berlin' }],
    ['a city with parentheses', 'Himeji (Hyogo), Japan<br>Gym', { venueName: 'Gym', venueCity: 'Himeji (Hyogo)', venueState: 'Japan', timeZone: 'Asia/Tokyo' }],
    ['the listed city before the one its venue is known for', 'King of Prussia, PA<br>Valley Forge Resort &amp; Casino', { ...VALLEY_FORGE, venueCity: 'King of Prussia' }],
    ['a venue between a town and its area and country', 'Corbera de Llobregat<br>Olympic Hall<br>Barcelona - SPAIN', { venueName: 'Olympic Hall', venueCity: 'Corbera de Llobregat', venueState: 'Spain', timeZone: 'Europe/Madrid' }],
    ['a venue between a city and its country', 'Kansai, Hyogo<br>Himeji Gym<br>Japan', { venueName: 'Himeji Gym', venueCity: 'Kansai', venueState: 'Hyogo', timeZone: 'Asia/Tokyo' }],
    ['a venue above a city and its country', 'Olympic Stadium<br>Athens<br>Greece', { venueName: 'Olympic Stadium', venueCity: 'Athens', venueState: 'Greece', timeZone: 'Europe/Athens' }],
    ['a venue below a list of who may enter', 'Open to Men, Women<br>Crowne Plaza', { venueName: 'Crowne Plaza', venueCity: 'TBD', venueState: 'TBD' }],
    ['an unknown venue above an airport', 'Crowne Plaza<br>Philadelphia Airport, PA', { venueName: 'Crowne Plaza', venueCity: 'TBD', venueState: 'TBD' }],
    ['a venue that starts with a number', 'Las Vegas, NV<br>24 Hour Fitness', { venueName: '24 Hour Fitness', venueCity: 'Las Vegas', venueState: 'NV', timeZone: 'America/Los_Angeles' }],
    ['a venue named with a note word', 'Las Vegas, NV<br>Results Fitness', { venueName: 'Results Fitness', venueCity: 'Las Vegas', venueState: 'NV', timeZone: 'America/Los_Angeles' }],
    ['a town and its area before a host', 'Corbera de Llobregat<br>Barcelona - SPAIN<br>Bay Area Barbell, CA', { venueName: 'TBD', venueCity: 'Corbera de Llobregat', venueState: 'Spain', timeZone: 'Europe/Madrid' }],
    ['a city abroad before a nearby one', 'Toronto, Ontario<br>Near Buffalo, NY', { venueName: 'TBD', venueCity: 'Toronto', venueState: 'Ontario' }],
    ['a country code that is also a state code', 'Toronto, ON, CA', { venueName: 'TBD', venueCity: 'Toronto', venueState: 'ON' }],
    ['a state followed by an aside', 'Reno, NV (Lake Tahoe)', { venueName: 'TBD', venueCity: 'Reno', venueState: 'NV', timeZone: 'America/Los_Angeles' }],
    ['a city after its postal code', '08001 Barcelona, Spain<br>Hall', { venueName: 'Hall', venueCity: 'Barcelona', venueState: 'Spain', timeZone: 'Europe/Madrid' }],
    ['an accented city', '\u00c1vila, Castilla', { venueName: 'TBD', venueCity: '\u00c1vila', venueState: 'Castilla' }],
    ['a place it cannot read', 'Hall 4, Level 2, Gate 3', { venueName: 'TBD', venueCity: 'TBD', venueState: 'TBD' }],
    ['a place not announced', 'TBA', { venueName: 'TBD', venueCity: 'TBD', venueState: 'TBD' }],
    ['a street number like a year', 'Agricenter Int. Expo<br>2001 Walnut Grove Rd<br>Memphis, TN 38120-2001', { venueName: 'Agricenter Int. Expo', venueCity: 'Memphis', venueState: 'TN', timeZone: 'America/Chicago' }],
    ['an airport hotel', 'Savannah, GA<br>Marriott Savannah Airport', { venueName: 'Marriott Savannah Airport', venueCity: 'Savannah', venueState: 'GA', timeZone: 'America/New_York' }],
    ['a country alone, without a state to mix with a stored city', 'Singapore<br>Sports Hub', { venueName: 'TBD', venueCity: 'TBD', venueState: 'TBD' }],
    ['an unlisted venue word before its city and state', 'Statehouse, Little Rock, AR', { venueName: 'TBD', venueCity: 'Little Rock', venueState: 'AR', timeZone: 'America/Chicago' }],
    ['a venue and a city with no state', 'Crowne Plaza, Baton Rouge<br>RESULTS', { venueName: 'TBD', venueCity: 'TBD', venueState: 'TBD' }],
    ['a venue, city and country on one line', 'Himeji Arena, Himeji, Japan', { venueName: 'TBD', venueCity: 'TBD', venueState: 'TBD' }],
    ['a venue with a room above its city', 'Agricenter Int. Expo, Hall B<br>7777 Walnut Grove Rd<br>Memphis, TN 38120', { venueName: 'Agricenter Int. Expo, Hall B', venueCity: 'Memphis', venueState: 'TN', timeZone: 'America/Chicago' }],
    ['a postal address below a known venue', 'Valley Forge Resort &amp; Casino<br>1160 First Ave<br>King of Prussia, PA 19406', { ...VALLEY_FORGE, venueCity: 'King of Prussia' }],
    ['two possible towns above a country', 'OAKA<br>Athens<br>Greece', { venueName: 'TBD', venueCity: 'TBD', venueState: 'TBD' }],
    ['a city and description', 'Niagara Falls, NY<br><br>This is a combined event', { venueName: 'TBD', venueCity: 'Niagara Falls', venueState: 'NY', timeZone: 'America/New_York' }],
    ['a city and state with no comma', 'Little Rock Arkansas<br>Statehouse Convention Center', { venueName: 'Statehouse Convention Center', venueCity: 'TBD', venueState: 'TBD' }],
    ['a place to be announced', 'To Be Announced', { venueName: 'TBD', venueCity: 'TBD', venueState: 'TBD' }],
    ['a venue on the line of its city', 'Crowne Plaza, Baton Rouge, LA', { venueName: 'Crowne Plaza', venueCity: 'Baton Rouge', venueState: 'LA', timeZone: 'America/Chicago' }],
    ['a town named like a venue', 'Hall in Tirol<br>Tirol - AUSTRIA', { venueName: 'TBD', venueCity: 'Hall in Tirol', venueState: 'Austria', timeZone: 'Europe/Vienna' }],
    ['a town above a known venue', 'Valley Forge<br>Valley Forge Resort &amp; Casino', VALLEY_FORGE],
    ['a town above a venue, with no state', 'Baton Rouge<br>Crowne Plaza', { venueName: 'Crowne Plaza', venueCity: 'TBD', venueState: 'TBD' }],
    ['a town repeated below its venue', 'Savannah<br>Olympic Hall<br>Savannah, GA 31401', { venueName: 'Olympic Hall', venueCity: 'Savannah', venueState: 'GA', timeZone: 'America/New_York' }],
    ['a town above an unlisted venue and a country', 'Athens<br>OAKA<br>Greece', { venueName: 'TBD', venueCity: 'TBD', venueState: 'TBD' }],
    ['an area and country joined by an en dash', 'Corbera de Llobregat<br>Barcelona \u2013 SPAIN', { venueName: 'TBD', venueCity: 'Corbera de Llobregat', venueState: 'Spain', timeZone: 'Europe/Madrid' }],
    ['a city and ZIP with no comma', 'Memphis TN 38120<br>Agricenter', { venueName: 'TBD', venueCity: 'TBD', venueState: 'TBD' }],
    ['two places that disagree', 'Toronto, Ontario<br>Bay Area Barbell, CA', { venueName: 'TBD', venueCity: 'TBD', venueState: 'TBD' }],
    ['a known venue and its state', 'Valley Forge Resort &amp; Casino, PA', VALLEY_FORGE],
    ['a venue and its state', 'Crowne Plaza, LA', { venueName: 'TBD', venueCity: 'TBD', venueState: 'TBD' }],
    ['a venue and its country', 'Olympic Stadium - Greece', { venueName: 'TBD', venueCity: 'TBD', venueState: 'TBD' }],
    ['a city that contains a venue word', 'College Station, TX', { venueName: 'TBD', venueCity: 'College Station', venueState: 'TX', timeZone: 'America/Chicago' }],
    ...['RESULTS (PDF)', 'Deadlift Event', 'Team Scores', 'Directions', 'Parking', 'Weigh In Times', 'Venue TBD', 'Results Here', 'RESULTS PDF', 'Results Day 1', 'Start Lists', 'Schedules', 'Event Page', 'AgriCenter Web Site', 'Cancellation Policy', 'Photo Gallery', 'Hotel Reservations', 'Non-Refundable', 'usamasters.net', 'PHOTOS', 'Host Hotel'].map(
      (note): VenueCase => [`"${note}" as a note`, `Baton Rouge, LA<br>${note}`, { venueName: 'TBD', venueCity: 'Baton Rouge', venueState: 'LA', timeZone: 'America/Chicago' }],
    ),
    ['the first venue before a hotel', 'Savannah, GA<br>Savannah Coliseum<br>Marriott Hotel', { venueName: 'Savannah Coliseum', venueCity: 'Savannah', venueState: 'GA', timeZone: 'America/New_York' }],
    ['the first venue before a known one', 'Philadelphia, PA<br>Liacouras Pavilion<br>Valley Forge Resort &amp; Casino', { venueName: 'Liacouras Pavilion', venueCity: 'Philadelphia', venueState: 'PA', timeZone: 'America/New_York' }],
    ['a city abroad and a ZIP that disagrees', 'Toronto, Ontario<br>Olympium<br>Buffalo, NY 14201', { venueName: 'TBD', venueCity: 'TBD', venueState: 'TBD' }],
    ['a town alone', 'Corbera de Llobregat<br>RESULTS', { venueName: 'TBD', venueCity: 'TBD', venueState: 'TBD' }],
    ['a town above a city and country', 'Corbera de Llobregat<br>Barcelona, SPAIN', { venueName: 'TBD', venueCity: 'TBD', venueState: 'TBD' }],
    ['a venue joined to its city', 'Niagara Convention Center Niagara Falls, NY', { venueName: 'TBD', venueCity: 'TBD', venueState: 'TBD' }],
    ['a street with no street word', 'Memphis, TN<br>1201 Broadway<br>Agricenter', { venueName: 'Agricenter', venueCity: 'Memphis', venueState: 'TN', timeZone: 'America/Chicago' }],
    ['a phone number', 'Baton Rouge, LA<br>225-555-1234<br>Crowne Plaza', { venueName: 'Crowne Plaza', venueCity: 'Baton Rouge', venueState: 'LA', timeZone: 'America/Chicago' }],
    ['a city whose name has a slash', 'Dallas/Fort Worth, TX<br>Hall', { venueName: 'Hall', venueCity: 'Dallas/Fort Worth', venueState: 'TX', timeZone: 'America/Chicago' }],
    ['a region no table lists', 'Toronto, Ontario<br>Olympium', { venueName: 'Olympium', venueCity: 'Toronto', venueState: 'Ontario' }],
    ['a US territory', 'Moca, Puerto Rico', { venueName: 'TBD', venueCity: 'Moca', venueState: 'Puerto Rico', timeZone: 'America/Puerto_Rico' }],
    ['only links and policies', 'RESULTS<br>LIVESTREAM<br>NO REFUNDS', { venueName: 'TBD', venueCity: 'TBD', venueState: 'TBD' }],
  ])('reads %s', (_case, location, venue) => {
    expect(listedOn(block('2027 Masters Open<br>Mar 3, 2027', location))).toEqual([{ name: '2027 Masters Open', startDate: '2027-03-03', endDate: '2027-03-03', ...venue }]);
  });

  it('leaves links above the dates out of the name', () => {
    const html = block('2026 Howard Cohen<br>American Masters<br>LIVESTREAM<br>FINAL Schedule<br>Hotels<br>Dec 2-6, 2026', 'Baton Rouge, LA');
    expect(listedOn(html)).toMatchObject([{ name: '2026 Howard Cohen American Masters', startDate: '2026-12-02', endDate: '2026-12-06' }]);
  });

  it('takes the time zone of a place beside the name from the country in the address', () => {
    const html = block('World Masters<br>Kansai, Hyogo<br>May 17-26, 2027', 'Himeji Gym<br>Japan');
    expect(listedOn(html)).toEqual([
      { name: 'World Masters', startDate: '2027-05-17', endDate: '2027-05-26', venueName: 'Himeji Gym', venueCity: 'Kansai', venueState: 'Hyogo', timeZone: 'Asia/Tokyo' },
    ]);
  });

  it('keeps a town named like a venue, and a name with commas, out of each other', () => {
    expect(listedOn(block('2027 Masters Open<br>Brooklyn Center, MN<br>Mar 3, 2027', ''))).toMatchObject([{ name: '2027 Masters Open', venueCity: 'TBD', venueState: 'TBD' }]);
    expect(listedOn(block('2027 World Masters<br>Championships, Athens, Greece<br>Mar 3, 2027', ''))).toMatchObject([{ name: '2027 World Masters Championships, Athens, Greece', venueCity: 'TBD' }]);
  });

  it('reads no place or name from a host above the dates', () => {
    const html = block('2027 Masters<br>Hosted by Bay Barbell, CA<br>Mar 3, 2027', 'Savannah, GA<br>Hall');
    expect(listedOn(html)).toEqual([
      { name: '2027 Masters', startDate: '2027-03-03', endDate: '2027-03-03', venueName: 'Hall', venueCity: 'Savannah', venueState: 'GA', timeZone: 'America/New_York' },
    ]);
  });

  describe('problems that need a person (#254)', () => {
    const ambiguous = (event: string, ...meets: string[]) => ({ event, meets });
    const renamed = (event: string, storedAs: string) => ({ event, storedAs });

    it('names one stable source per ambiguous event and per renamed meet', () => {
      const failures = usamwEventFailures({
        ambiguousEvents: [ambiguous('Spring Open', 'Meet A', 'Meet B')],
        renamedEvents: [renamed('2027 Masters Open', '2027 Masters Open (USAMW)'), renamed('2027 Masters Open 2', '2027 Masters Open 2 (USAMW 2)')],
        undated: [],
      });
      expect(failures.map((f) => f.source)).toEqual(['event Spring Open', 'meet 2027 Masters Open', 'meet 2027 Masters Open 2']);
      expect(itemAt(failures, 0).error).toContain('Meet A / Meet B');
      expect(itemAt(failures, 1).error).toContain('"2027 Masters Open (USAMW)"');
      expect(usamwEventFailures({ ambiguousEvents: [], renamedEvents: [], undated: [] })).toEqual([]);
    });
  });
});
