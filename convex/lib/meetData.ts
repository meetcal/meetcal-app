import { isListOf, isPairOf, isRecord, isString, isStringList } from './json';
import { ATHLETE_RESULTS_MAX, MEET_RESULTS_MAX, MEET_RESULT_TITLES_MAX, MEET_ROSTER_MAX, MEET_SESSIONS_MAX, readAll } from './boundedRead';
import type { QueryCtx } from '../_generated/server';
import { isoDateOf } from './dates';
import type { Doc } from '../_generated/dataModel';
import { mapInBatches } from './concurrency';
import { normalizeName } from './names';
import { readSummaries } from './history';
import { hasSession } from './roster';
import { athleteGenderLabel } from './normalize';
import { accumulateBests, bestsSince, namedBests, toApiLiftingResult, ZERO_BESTS, type ApiLiftingResult, type NamedBests, type YearBests } from './results';
import { compareBytes, compareCollated } from './sort';
import { liftersAtRows } from './startList';
import { isMeetTimeZone } from './validation';
import { HIDDEN_FEDERATIONS, isShownByDefault } from './federations';
import { INDEX_RANGES_ONE_QUERY_MAY_READ } from './readBudget';

export type ApiMeet = {
  id: string;
  name: string;
  federation: string;
  status: string;
  start_date: string;
  end_date: string;
  time_zone: string;
  venue_name: string;
  venue_street: string;
  venue_city: string;
  venue_state: string;
  venue_zip: string;
  venue_map_pdf_url: string | null;
  venue_map_apple_url: string | null;
};

export function toApiMeet(meet: Doc<'meets'>): ApiMeet {
  return {
    id: meet._id,
    name: meet.name,
    federation: meet.federation ?? '',
    status: meet.status,
    start_date: meet.startDate,
    end_date: meet.endDate,
    time_zone: meet.timeZone,
    venue_name: meet.venueName,
    venue_street: meet.venueStreet,
    venue_city: meet.venueCity,
    venue_state: meet.venueState,
    venue_zip: meet.venueZip,
    venue_map_pdf_url: meet.venueMapPdfUrl ?? null,
    venue_map_apple_url: meet.venueMapAppleUrl ?? null,
  };
}

export const MEET_ROWS_READ_PER_NAME = 2;

export async function meetsNamed(ctx: QueryCtx, name: string, limit = MEET_ROWS_READ_PER_NAME): Promise<Doc<'meets'>[]> {
  return ctx.db
    .query('meets')
    .withIndex('by_name', (q) => q.eq('name', name))
    .take(limit);
}

export function oldestMeetNamed(name: string, rows: readonly Doc<'meets'>[]): Doc<'meets'> | null {
  if (rows.length > 1) console.warn(`meets: more than one meet named ${JSON.stringify(name)}; using the oldest`);
  return oldestMeet(rows);
}

export async function meetByName(ctx: QueryCtx, name: string): Promise<Doc<'meets'> | null> {
  return oldestMeetNamed(name, await meetsNamed(ctx, name));
}

export function oldestMeet<T extends { _creationTime: number }>(rows: readonly T[]): T | null {
  return rows.reduce<T | null>((oldest, row) => (oldest === null || row._creationTime < oldest._creationTime ? row : oldest), null);
}

export function isPlaceholderMeet(meet: { timeZone: string; venueName: string; venueCity: string }): boolean {
  return !isMeetTimeZone(meet.timeZone) && [meet.venueName, meet.venueCity].every((field) => field.trim().length === 1);
}

export const MAX_DISAMBIGUATED_NAMES = 10;

export function disambiguatedMeetName(name: string, federation: string, attempt = 1): string {
  return attempt === 1 ? `${name} (${federation})` : `${name} (${federation} ${attempt})`;
}

export type ZoneFormatters = Map<string, Intl.DateTimeFormat | null>;

export function meetLocalDate(instant: number, timeZone: string, formatters: ZoneFormatters = new Map()): string {
  const formatter = zoneFormatter(timeZone, formatters);
  if (!formatter) return isoDateOf(instant);
  const parts = formatter.formatToParts(instant);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

export function zoneFormatter(timeZone: string, formatters: ZoneFormatters): Intl.DateTimeFormat | null {
  if (!formatters.has(timeZone)) {
    let formatter: Intl.DateTimeFormat | null;
    try {
      formatter = timeZone.trim()
        ? new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
        : null;
    } catch {
      formatter = null;
    }
    formatters.set(timeZone, formatter);
  }
  return formatters.get(timeZone) ?? null;
}

export function addMonths(date: string, months: number): string {
  const [year = Number.NaN, month = Number.NaN, day = Number.NaN] = date.split('-').map(Number);
  const target = new Date(Date.UTC(year, month - 1 + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, lastDay));
  return isoDateOf(target.getTime());
}

export type ApiScheduleRow = {
  date: string;
  meet: string;
  platform: string;
  session_id: number;
  start_time: string;
  weigh_in_time: string;
  weight_class: string;
};

async function scheduleDocs(ctx: QueryCtx, meet: string): Promise<Doc<'session_schedule'>[]> {
  return await readAll(
    ctx.db
      .query('session_schedule')
      .withIndex('by_meet', (q) => q.eq('meet', meet)),
    MEET_SESSIONS_MAX,
    'sessions of one meet',
  );
}

function toApiScheduleRow(row: Doc<'session_schedule'>): ApiScheduleRow {
  return {
    date: row.date,
    meet: row.meet,
    platform: row.platform,
    session_id: row.sessionId,
    start_time: row.startTime,
    weigh_in_time: row.weighInTime,
    weight_class: row.weightClass,
  };
}

export async function computeScheduleRows(ctx: QueryCtx, meet: string): Promise<ApiScheduleRow[]> {
  return (await scheduleDocs(ctx, meet))
    .map(toApiScheduleRow)
    .sort((a, b) => compareBytes(a.date, b.date) || a.session_id - b.session_id || compareBytes(a.platform, b.platform));
}

export type PackageScheduleDay = {
  date: string;
  sessions: {
    session_id: number;
    start_time: string;
    weigh_in_time: string;
    platforms: { platform: string; weight_class: string; start_time: string; weigh_in_time: string }[];
  }[];
};

export function packageSchedule(rows: readonly ApiScheduleRow[]): PackageScheduleDay[] {
  const ordered = [...rows].sort(
    (a, b) =>
      compareCollated(a.date, b.date) || a.session_id - b.session_id || compareCollated(a.platform, b.platform),
  );
  const days: PackageScheduleDay[] = [];
  for (const row of ordered) {
    let day = days.find((d) => d.date === row.date);
    if (!day) {
      day = { date: row.date, sessions: [] };
      days.push(day);
    }
    let session = day.sessions.find((s) => s.session_id === row.session_id);
    if (!session) {
      session = { session_id: row.session_id, start_time: row.start_time, weigh_in_time: row.weigh_in_time, platforms: [] };
      day.sessions.push(session);
    }
    session.platforms.push({
      platform: row.platform,
      weight_class: row.weight_class,
      start_time: row.start_time,
      weigh_in_time: row.weigh_in_time,
    });
  }
  return days;
}

export type RosterItem = {
  member_id: string;
  name: string;
  age: number;
  club: string;
  wso: string | null;
  gender: string;
  weight_class: string;
  entry_total: number;
  adaptive: boolean;
  session: {
    session_number: number;
    session_platform: string;
    date: string | null;
    start_time: string | null;
    weigh_in_time: string | null;
  } | null;
  j: number;
};

export async function rosterDocs(ctx: QueryCtx, meet: string): Promise<Doc<'athletes'>[]> {
  return await readAll(
    ctx.db
      .query('athletes')
      .withIndex('by_meet', (q) => q.eq('meet', meet)),
    MEET_ROSTER_MAX,
    'athletes of one meet',
  );
}

export async function rosterNames(ctx: QueryCtx, meet: string): Promise<string[]> {
  return (await rosterDocs(ctx, meet)).map((athlete) => athlete.name);
}

function scheduleKey(sessionId: number, platform: string): string {
  return `${sessionId}\u0000${platform}`;
}

export function joinRoster(athletes: Doc<'athletes'>[], schedule: readonly ApiScheduleRow[]): RosterItem[] {
  const bySession = new Map<string, ApiScheduleRow[]>();
  for (const row of schedule) {
    const key = scheduleKey(row.session_id, row.platform);
    const list = bySession.get(key);
    if (list) list.push(row);
    else bySession.set(key, [row]);
  }
  const byName = [...athletes].sort((a, b) => compareCollated(a.name, b.name));
  const rowsOfAthlete = (athlete: Doc<'athletes'>) => (hasSession(athlete) ? (bySession.get(scheduleKey(athlete.sessionNumber!, athlete.sessionPlatform!)) ?? []) : []);
  return liftersAtRows(byName, rowsOfAthlete).map(({ athlete, row: s, j }) => ({
    member_id: athlete.memberId,
    name: athlete.name,
    age: athlete.age,
    club: athlete.club,
    wso: athlete.wso ?? null,
    gender: athleteGenderLabel(athlete.gender),
    weight_class: athlete.weightClass,
    entry_total: athlete.entryTotal,
    adaptive: athlete.adaptive,
    session: hasSession(athlete)
      ? {
          session_number: athlete.sessionNumber!,
          session_platform: athlete.sessionPlatform!,
          date: s?.date ?? null,
          start_time: s?.start_time ?? null,
          weigh_in_time: s?.weigh_in_time ?? null,
        }
      : null,
    j,
  }));
}

export async function computeRoster(ctx: QueryCtx, meet: string, schedule?: readonly ApiScheduleRow[]): Promise<RosterItem[]> {
  const [athletes, rows] = await Promise.all([
    rosterDocs(ctx, meet),
    schedule ? Promise.resolve(schedule) : computeScheduleRows(ctx, meet),
  ]);
  return joinRoster(athletes, rows);
}

export function packageAthlete({ j: _j, ...athlete }: RosterItem) {
  return athlete;
}

export function plainRoster(items: readonly RosterItem[], meet: string) {
  return items
    .filter((item) => item.j === 0)
    .sort((a, b) => compareBytes(a.name, b.name))
    .map((item) => ({
      member_id: item.member_id,
      adaptive: item.adaptive,
      age: item.age,
      club: item.club,
      entry_total: item.entry_total,
      gender: item.gender,
      meet,
      name: item.name,
      session_number: item.session?.session_number ?? null,
      session_platform: item.session?.session_platform ?? null,
      weight_class: item.weight_class,
      wso: item.wso,
    }));
}

export function athletesWithSessions(items: readonly RosterItem[], sessionNumber?: number, platform?: string): SessionRow[] {
  const rows = items.map(sessionRow);
  return sessionNumber === undefined && platform === undefined ? rows : narrowSessions(rows, sessionNumber, platform);
}

function sessionRow(item: RosterItem) {
  return {
    member_id: item.member_id,
    name: item.name,
    age: item.age,
    club: item.club,
    wso: item.wso,
    gender: item.gender,
    weight_class: item.weight_class,
    entry_total: item.entry_total,
    adaptive: item.adaptive,
    session_number: item.session?.session_number ?? null,
    session_platform: item.session?.session_platform ?? null,
    date: item.session?.date ?? null,
    start_time: item.session?.start_time ?? null,
    weigh_in_time: item.session?.weigh_in_time ?? null,
  };
}

export type SessionRow = ReturnType<typeof sessionRow>;

export const isSessionRow = (item: unknown): item is SessionRow =>
  isRecord(item) && typeof item.name === 'string' && 'date' in item && 'session_number' in item && 'session_platform' in item;

export function narrowSessions(rows: readonly SessionRow[], sessionNumber?: number, platform?: string): SessionRow[] {
  const platformKey = platform === undefined ? undefined : normalizeName(platform);
  return rows.filter(
    (row) =>
      row.date !== null &&
      row.session_number !== null &&
      row.session_platform !== null &&
      (sessionNumber === undefined || row.session_number === sessionNumber) &&
      (platformKey === undefined || normalizeName(row.session_platform) === platformKey),
  );
}

export type MeetRowTable = 'lifting_results' | 'athletes';

const HIDDEN_IN_INDEX_ORDER = [...HIDDEN_FEDERATIONS].sort(compareBytes);

const SHOWN_BESIDE_HIDDEN_RANGES = HIDDEN_IN_INDEX_ORDER.length + 1;

export const SHOWN_RESULT_RANGES = 1 + SHOWN_BESIDE_HIDDEN_RANGES;

export type MeetPageBudget = { ranges: number };

export const meetPageBudget = (): MeetPageBudget => ({ ranges: INDEX_RANGES_ONE_QUERY_MAY_READ });

export type MeetBounds = { after: string | null; before?: string };

export type MeetRowStep<Row> = { kind: 'row'; row: Row } | { kind: 'end' } | { kind: 'paused'; after: string };

async function shownResultBesideHidden(ctx: QueryCtx, meet: string): Promise<Doc<'lifting_results'> | null> {
  let after: string | null = null;
  for (const before of [...HIDDEN_IN_INDEX_ORDER, null]) {
    const lower = after;
    const row = await ctx.db
      .query('lifting_results')
      .withIndex('by_meet_and_federation', (q) => {
        const ofMeet = q.eq('meet', meet);
        const above = lower === null ? ofMeet : ofMeet.gt('federation', lower);
        return before === null ? above : above.lt('federation', before);
      })
      .first();
    if (row !== null) return row;
    after = before;
  }
  return null;
}

export async function shownResultOfMeetWithRanges(ctx: QueryCtx, meet: string): Promise<{ row: Doc<'lifting_results'> | null; ranges: number }> {
  const first = await ctx.db
    .query('lifting_results')
    .withIndex('by_meet', (q) => q.eq('meet', meet))
    .first();
  if (first === null || isShownByDefault(first.federation)) return { row: first, ranges: 1 };
  return { row: await shownResultBesideHidden(ctx, meet), ranges: SHOWN_RESULT_RANGES };
}

export async function shownResultOfMeet(ctx: QueryCtx, meet: string) {
  return (await shownResultOfMeetWithRanges(ctx, meet)).row;
}

function pausedAt<Row>(cursor: string | null): MeetRowStep<Row> {
  if (cursor === null) throw new Error(`a meet page needs at least ${SHOWN_RESULT_RANGES} index ranges to read its first meet`);
  return { kind: 'paused', after: cursor };
}

async function nextShownResult(ctx: QueryCtx, { after, before }: MeetBounds, budget: MeetPageBudget): Promise<MeetRowStep<Doc<'lifting_results'>>> {
  let cursor = after;
  while (budget.ranges >= SHOWN_RESULT_RANGES) {
    budget.ranges -= 1;
    const row = await ctx.db
      .query('lifting_results')
      .withIndex('by_meet', (q) => {
        const above = cursor === null ? q : q.gt('meet', cursor);
        return before === undefined ? above : above.lt('meet', before);
      })
      .first();
    if (row === null) return { kind: 'end' };
    if (isShownByDefault(row.federation)) return { kind: 'row', row };
    budget.ranges -= SHOWN_BESIDE_HIDDEN_RANGES;
    const shown = await shownResultBesideHidden(ctx, row.meet);
    if (shown !== null) return { kind: 'row', row: shown };
    cursor = row.meet;
  }
  return pausedAt(cursor);
}

async function nextAthleteRow(ctx: QueryCtx, { after, before }: MeetBounds, budget: MeetPageBudget): Promise<MeetRowStep<Doc<'athletes'>>> {
  if (budget.ranges < 1) return pausedAt(after);
  budget.ranges -= 1;
  const row = await ctx.db
    .query('athletes')
    .withIndex('by_meet', (q) => {
      const above = after === null ? q : q.gt('meet', after);
      return before === undefined ? above : above.lt('meet', before);
    })
    .first();
  return row === null ? { kind: 'end' } : { kind: 'row', row };
}

export async function nextMeetRow(
  ctx: QueryCtx,
  table: MeetRowTable,
  bounds: MeetBounds,
  budget: MeetPageBudget,
): Promise<MeetRowStep<Doc<'lifting_results'> | Doc<'athletes'>>> {
  return table === 'lifting_results' ? await nextShownResult(ctx, bounds, budget) : await nextAthleteRow(ctx, bounds, budget);
}

export async function meetHasRows(ctx: QueryCtx, table: MeetRowTable, meet: string): Promise<boolean> {
  if (table === 'lifting_results') return (await shownResultOfMeet(ctx, meet)) !== null;
  return (
    (await ctx.db
      .query('athletes')
      .withIndex('by_meet', (q) => q.eq('meet', meet))
      .first()) !== null
  );
}

export function linkedResultTitles(ctx: QueryCtx, meet: string) {
  return ctx.db.query('meet_result_titles').withIndex('by_meet', (q) => q.eq('meet', meet));
}

export function resultTitlesOf(meet: string, linked: readonly { title: string }[]): string[] {
  return [meet, ...linked.map((row) => row.title).filter((title) => title !== meet)];
}

export async function meetResultTitles(ctx: QueryCtx, meet: string): Promise<string[]> {
  return resultTitlesOf(meet, await readAll(linkedResultTitles(ctx, meet), MEET_RESULT_TITLES_MAX, 'results titles linked to one meet'));
}

export async function meetResultDocs(ctx: QueryCtx, meet: string): Promise<Doc<'lifting_results'>[]> {
  const titles = await meetResultTitles(ctx, meet);
  const groups = await Promise.all(
    titles.map((title) =>
      readAll(
        ctx.db
          .query('lifting_results')
          .withIndex('by_meet', (q) => q.eq('meet', title)),
        MEET_RESULTS_MAX,
        'results of one meet',
      ),
    ),
  );
  return groups.flat().filter((row) => isShownByDefault(row.federation));
}

export function byNameThenNewest(a: { name: string; date: string }, b: { name: string; date: string }): number {
  return compareCollated(a.name, b.name) || compareBytes(b.date, a.date);
}

export async function computeMeetResults(ctx: QueryCtx, meet: string): Promise<ApiLiftingResult[]> {
  return (await meetResultDocs(ctx, meet)).sort(byNameThenNewest).map(toApiLiftingResult);
}

export type TimelinePoint = [string, number, number, number];

export type Timeline = [string, TimelinePoint[]];

export type TimelinesView = [['names', string[]], ...Timeline[]];

const isTimelinePoint = (point: unknown): point is TimelinePoint =>
  Array.isArray(point) && point.length === 4 && typeof point[0] === 'string' && typeof point[1] === 'number' && typeof point[2] === 'number' && typeof point[3] === 'number';

const isTimeline = isPairOf(isString, isListOf(isTimelinePoint));

export function readTimelinesView(items: readonly unknown[]): { names: string[]; timelines: Timeline[] } {
  const [first, ...rest] = items;
  if (!isPairOf(isString, isStringList)(first) || first[0] !== 'names' || !isListOf(isTimeline)(rest)) throw new Error('the timelines view is not stored in the shape it is read in');
  return { names: first[1], timelines: rest };
}

function timelinePoint(row: Doc<'lifting_results'>): TimelinePoint {
  const bests = accumulateBests(ZERO_BESTS, row);
  return [row.date, bests.best_snatch, bests.best_cj, bests.best_total];
}

export const TIMELINE_READ_BATCH = 250;

const timelineKeys = (names: readonly string[]) => Array.from(new Set(names.map(normalizeName))).sort(compareBytes);

export async function computeTimelines(ctx: QueryCtx, names: readonly string[], horizon: string): Promise<Timeline[]> {
  const summaries = await readSummaries(ctx, timelineKeys(names));
  return Array.from(summaries, ([key, { marks }]): Timeline => [key, marks.filter(([date]) => date >= horizon).reverse()]);
}

export async function timelinesFromResults(ctx: QueryCtx, names: readonly string[], horizon: string): Promise<Timeline[]> {
  return mapInBatches(timelineKeys(names), TIMELINE_READ_BATCH, async (key): Promise<Timeline> => {
    const rows = await readAll(
      ctx.db
        .query('lifting_results')
        .withIndex('by_nameKey_and_date', (q) => q.eq('nameKey', key).gte('date', horizon)),
      ATHLETE_RESULTS_MAX,
      'results of one athlete',
    );
    return [key, rows.filter((row) => isShownByDefault(row.federation)).map(timelinePoint)];
  });
}

export function yearBestsFromTimelines(
  names: readonly string[],
  timelines: readonly Timeline[],
  sinceDate: string,
): NamedBests[] {
  const byKey = new Map<string, YearBests>();
  for (const [key, points] of timelines) {
    const bests = bestsSince(points, sinceDate);
    if (bests) byKey.set(key, bests);
  }
  return namedBests(names, byKey);
}

export function packageStaticText(
  meet: ApiMeet,
  schedule: readonly ApiScheduleRow[],
  athletes: readonly unknown[],
  results: readonly ApiLiftingResult[],
): string {
  return (
    `{"meet":${JSON.stringify(meet)},"schedule":${JSON.stringify(packageSchedule(schedule))},` +
    `"athletes":${JSON.stringify(athletes)},"meet_results":${JSON.stringify(results)}`
  );
}

export * from './clubStats';
