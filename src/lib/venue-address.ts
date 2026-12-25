import type { Venue } from '@/data/types/meet';
import { readOldFormat } from '@/lib/old-formats';

const PLACEHOLDER_PART = 'unknown';

function realPart(value: string | null | undefined): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return readOldFormat('unknownVenueParts', () => (trimmed.toLowerCase() === PLACEHOLDER_PART ? '' : trimmed));
}

export interface VenueAddressLines {
  name: string;
  street: string;
  locality: string;
}

export function venueAddressLines(venue: Venue | null | undefined): VenueAddressLines {
  const address = venue?.address;
  const city = realPart(address?.city);
  const stateZip = [realPart(address?.state), realPart(address?.zip)].filter(Boolean).join(' ');
  return {
    name: realPart(venue?.name),
    street: realPart(address?.street),
    locality: [city, stateZip].filter(Boolean).join(', '),
  };
}

export function formatVenueLocation(
  venue: Venue | null | undefined,
  meetName?: string | null,
): string {
  const { name, street, locality } = venueAddressLines(venue);
  const hasAddress = Boolean(street || locality);
  const isStandInName = Boolean(meetName) && name === meetName?.trim();
  if (!hasAddress && (!name || isStandInName)) return '';
  return [name, street, locality].filter(Boolean).join(', ');
}
