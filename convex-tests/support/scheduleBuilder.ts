import type { WithoutSystemFields } from 'convex/server';
import type { Doc } from '../../convex/_generated/dataModel';

export type MeetRow = WithoutSystemFields<Doc<'meets'>>;

export const builderMeet = (overrides: Partial<MeetRow> = {}): MeetRow => ({
  name: 'Turkey Cup',
  venueName: 'Gym',
  venueStreet: '1 Main St',
  venueCity: 'Austin',
  venueState: 'TX',
  venueZip: '78701',
  timeZone: 'America/Chicago',
  startDate: '2027-03-06',
  endDate: '2027-03-06',
  status: 'upcoming',
  federation: 'USAW',
  sourceId: '15084',
  updatedAt: 1,
  ...overrides,
});
