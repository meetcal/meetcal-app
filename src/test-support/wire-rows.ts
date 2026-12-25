export function meetRow(name: string, venue = 'Hall') {
  return {
    name,
    start_date: '2026-06-20',
    end_date: '2026-06-21',
    time_zone: 'America/New_York',
    status: 'upcoming',
    venue_name: venue,
    venue_city: 'City',
    venue_state: 'ST',
    venue_street: '1 Main',
    venue_zip: '00000',
  };
}

export const PACKAGE_MEET = {
  id: 'meet-a',
  federation: 'USAW',
  ...meetRow('Meet A'),
  venue_map_pdf_url: null,
  venue_map_apple_url: null,
};

export const athleteRow = {
  member_id: '1', name: 'Athlete A', adaptive: false, age: 24, club: 'Club',
  entry_total: 250, gender: 'Men', weight_class: '73kg',
  session_number: 2, session_platform: 'Blue',
};

export const resultRow = {
  id: 1, event_id: 'e1', meet: 'Test Meet', date: '2026-06-20', name: 'Athlete A',
  age: 'Open', body_weight: 72.5, snatch1: 100, snatch2: 0, snatch3: 0, snatch_best: 100,
  cj1: 120, cj2: 0, cj3: 0, cj_best: 120, total: 220,
};
