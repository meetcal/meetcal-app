import { normalizeName } from '../../convex/lib/names';
import { meetKey } from '../../convex/lib/viewKeys';
import { readViewJsonAnyAge, viewHeader } from '../../convex/lib/views';
import { buildMeetTimelines } from '../../convex/views';
import { fakeDb, handlerOf } from '../fakeDb';

export type Row = Record<string, unknown>;

export const MEET = 'Open';

const ALWAYS_BUILT_IN_FULL = 'Open, built in full';

export const entrant = (name: string, meet = MEET): Row => ({ name, meet, memberId: name, age: 30, club: 'Club', gender: 'Women', weightClass: '64kg', entryTotal: 1, adaptive: false });

export const result = (name: string, date: string, total: number, values: Row = {}): Row => ({
  eventId: `event ${date}`,
  meet: `Meet of ${date}`,
  name,
  nameKey: normalizeName(name),
  date,
  federation: 'USAW',
  adaptive: false,
  snatchBest: total / 2 - 10,
  cjBest: total / 2 + 10,
  total,
  ...values,
});

export function timelineWorld(roster: readonly string[], results: readonly Row[] = []) {
  const fake = fakeDb({ athletes: roster.flatMap((name) => [entrant(name), entrant(name, ALWAYS_BUILT_IN_FULL)]), lifting_results: [...results] });
  const ctx = { db: fake.db } as never;
  const buildViewOf = (meet: string, changed?: readonly string[]) => handlerOf<Row, number>(buildMeetTimelines)(ctx, changed === undefined ? { meet } : { meet, changed });
  const viewOf = async (meet: string) => {
    const key = meetKey(meet, 'timelines');
    const header = await viewHeader(ctx, key);
    return { horizon: header?.meta, chunks: header?.chunk_count, json: await readViewJsonAnyAge(ctx, key) };
  };
  return {
    fake,
    ctx,
    build: (changed?: readonly string[]) => buildViewOf(MEET, changed),
    stored: () => viewOf(MEET),
    builtInFull: async () => {
      await buildViewOf(ALWAYS_BUILT_IN_FULL);
      return await viewOf(ALWAYS_BUILT_IN_FULL);
    },
    pointsOf: async (key: string) => {
      const items = JSON.parse((await viewOf(MEET)).json ?? '[]') as [string, unknown][];
      return items.find(([itemKey]) => itemKey === key)?.[1];
    },
    resultOf: (name: string, date: string) => {
      const row = fake.docs('lifting_results').find((doc) => doc.name === name && doc.date === date);
      if (row === undefined) throw new Error(`no result of ${name} on ${date}`);
      return row._id;
    },
  };
}
