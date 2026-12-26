import type { WithoutSystemFields } from 'convex/server';
import type { Doc } from '../../convex/_generated/dataModel';
import { preview } from '../../convex/scheduleBuilder';
import { publications } from '../../convex/schedulePublications';
import type { fakeServer } from './server';

export async function previewed(store: ReturnType<typeof fakeServer>, user: string, args: Record<string, unknown>) {
  const { previewHash } = await store.as(null)(preview, args) as { previewHash: string };
  const history = await store.as(user)(publications, { meet: args.meet }) as { publications: { id: string }[] };
  return { ...args, expectedDraft: null, expectedPublication: history.publications[0]?.id ?? null, previewHash };
}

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
