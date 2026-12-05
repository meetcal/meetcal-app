export type MeetName = string;

export interface Venue {
  name: string;
  address: {
    street: string;
    city: string;
    state: string;
    zip: string;
  };
}

export interface TimeConfig {
  timeZone: string;
  timeZoneIdentifier: string;
  abbreviation: string;
  utcOffset: number;
}

export interface DateRange {
  start: string;
  end: string;
}

export interface MeetConfig {
  name: MeetName;
  venue: Venue;
  time: TimeConfig;
  dates: DateRange;
  timeZoneUnknown?: boolean;
}

export interface Meet {
  id: string;
  name: MeetName;
  venue: Venue;
  venueMapPdfUrl?: string | null;
  venueMapAppleUrl?: string | null;
  time: TimeConfig;
  dates: DateRange;
  status: 'upcoming' | 'ongoing' | 'completed';
  timeZoneUnknown?: boolean;
  settings?: {
    [key: string]: unknown;
  };
}

export function isMeetName(
  meet: string | null,
  allowedNames?: ReadonlySet<string>,
): meet is MeetName {
  if (meet === null || typeof meet !== "string") return false;
  if (allowedNames !== undefined) return allowedNames.has(meet);
  return true;
} 