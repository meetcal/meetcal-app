import { linkedResultTitles, resultTitlesOf, sessionRosterDocs } from './lib/meetReads';
import { isAnything, isString } from './lib/json';
import { MEETS_MAX, readAll } from './lib/boundedRead';
import { v } from 'convex/values';
import { premiumQuery } from './lib/access';
import { query, type QueryCtx } from './_generated/server';
import { revalidated, revalidatedJson, revalidatedText } from './lib/etag';
import {
  addMonths,
  athletesWithSessions,
  computeMeetResults,
  computeRoster,
  computeScheduleRows,
  computeTimelines,
  isPlaceholderMeet,
  joinRoster,
  meetByName,
  meetsNamed,
  MEET_ROWS_READ_PER_NAME,
  oldestMeetNamed,
  meetLocalDate,
  narrowSessions,
  meetPageBudget,
  nextMeetRow,
  packageAthlete,
  packageStaticText,
  plainRoster,
  rosterNames,
  toApiMeet,
  yearBestsFromTimelines,
  isSessionRow,
  readTimelinesView,
  type SessionRow,
  type ZoneFormatters,
} from './lib/meetData';
import { namesOfLifter } from './lib/lifterCandidates';
import { membershipsOfLifter, registrationsOfMember } from './lib/lifterHistory';
import {
  compareUpcomingEntries,
  entrantIdentity,
  isEntrant,
  latestStartWithin,
  meetsStartingWithin,
  UPCOMING_ENTRY_MAX_DAYS,
  upcomingEntryOf,
  type EntrantIdentity,
} from './lib/upcomingEntry';
import { type Attendance, attendanceByYear, type AttendanceFacts, attendanceOf, type YearAttendance } from './lib/attendance';
import { apiRowOf, rosterPersonKey } from './lib/lifterKeys';
import { DOCUMENTS_BEFORE_THE_OVERFLOW_PROBE, takeWithinBudget, tooLargeToRead, type DocumentBudget } from './lib/readBudget';
import { compareBytes } from './lib/sort';
import { matchingMeetNames, MAX_MATCHING_WORDS, parseMeetNames } from './lib/meetNameMatch';
import { MEET_NAMES_VIEW, meetKey, meetSessionKey } from './lib/viewKeys';
import { readFreshView, readViewJsonAnyAge } from './lib/views';
import { apiError, requireCountUpTo, requireIsoDate, requireNonEmpty, requireTextList } from './lib/validation';
import { isShownByDefault } from './lib/federations';
import { DAY_MS, HOUR_MS } from './lib/dates';

const UPCOMING_WINDOW_MONTHS = 3;

const MAX_CLIENT_CLOCK_SKEW_MS = DAY_MS;


export function upcomingWindowNow(clientNow: number, serverNow: number): number {
  if (!Number.isFinite(clientNow) || clientNow % HOUR_MS !== 0) {
    throw apiError(400, 'now must be a whole hour in milliseconds (rounded down)');
  }
  if (Math.abs(clientNow - serverNow) <= MAX_CLIENT_CLOCK_SKEW_MS) return clientNow;
  return Math.floor(serverNow / HOUR_MS) * HOUR_MS;
}

export const list = query({
  args: { now: v.number(), ifNoneMatch: v.optional(v.string()) },
  handler: async (ctx, { now: clientNow, ifNoneMatch }) => {
    const now = upcomingWindowNow(clientNow, Date.now());
    const formatters: ZoneFormatters = new Map();
    const meets = (await upcomingAndOngoingMeets(ctx))
      .filter((meet) => !isPlaceholderMeet(meet) && meet.startDate <= addMonths(meetLocalDate(now, meet.timeZone, formatters), UPCOMING_WINDOW_MONTHS))
      .sort((a, b) => compareBytes(a.startDate, b.startDate));
    return revalidated(meets.map(toApiMeet), ifNoneMatch);
  },
});

async function upcomingAndOngoingMeets(ctx: QueryCtx, latestStart?: string) {
  const [upcoming = [], ongoing = []] = await Promise.all(
    (['upcoming', 'ongoing'] as const).map((status) =>
      readAll(
        ctx.db
          .query('meets')
          .withIndex('by_status_and_start_date', (q) => {
            const withStatus = q.eq('status', status);
            return latestStart === undefined ? withStatus : withStatus.lte('startDate', latestStart);
          }),
        MEETS_MAX,
        'meets',
      ),
    ),
  );
  return [...upcoming, ...ongoing];
}

export const upcomingEntry = query({
  args: { name: v.string(), lifter: v.optional(v.string()), now: v.number(), days: v.optional(v.number()) },
  handler: async (ctx, { name, lifter, now: clientNow, days = UPCOMING_ENTRY_MAX_DAYS }) => {
    requireNonEmpty('name', name);
    if (lifter !== undefined) requireNonEmpty('lifter', lifter);
    requireCountUpTo('days', days, UPCOMING_ENTRY_MAX_DAYS);
    const now = upcomingWindowNow(clientNow, Date.now());
    const [meets, identity] = await Promise.all([
      upcomingAndOngoingMeets(ctx, latestStartWithin(now, days)).then((open) => meetsStartingWithin(open, now, days)),
      entrantIdentityOf(ctx, name, lifter),
    ]);
    const entries = await Promise.all(
      meets.map(async (meet) => (await entrantRowsOfMeet(ctx, meet.name, identity)).map((row) => upcomingEntryOf(meet, row))),
    );
    return entries.flat().sort(compareUpcomingEntries);
  },
});

async function entrantIdentityOf(ctx: QueryCtx, name: string, lifter: string | undefined): Promise<EntrantIdentity> {
  if (lifter === undefined) return entrantIdentity(name, [], [], []);
  const [nameKeys, memberships] = await Promise.all([namesOfLifter(ctx, lifter), membershipsOfLifter(ctx, lifter)]);
  const registrations = await Promise.all(memberships.map((membership) => registrationsOfMember(ctx, membership)));
  return entrantIdentity(name, nameKeys, memberships, registrations.flat().map((registration) => registration.meet));
}

async function entrantRowsOfMeet(ctx: QueryCtx, meet: string, identity: EntrantIdentity): Promise<SessionRow[]> {
  if (!identity.registeredMeets.has(meet) && (await freshRosterKeysLackAll(ctx, meet, identity.nameKeys))) return [];
  return (await sessionRowsOfMeet(ctx, meet)).filter((row) => isEntrant(identity, row));
}

async function freshRosterKeysLackAll(ctx: QueryCtx, meet: string, nameKeys: ReadonlySet<string>): Promise<boolean> {
  const view = await readFreshView(ctx, meetKey(meet, 'keys'));
  if (!view) return false;
  return (await view.items(isString)).every((key) => !nameKeys.has(key));
}

async function sessionRowsOfMeet(ctx: QueryCtx, meet: string): Promise<SessionRow[]> {
  const view = await readFreshView(ctx, meetKey(meet, 'sessions'));
  if (view) return await view.items(isSessionRow);
  return athletesWithSessions(await computeRoster(ctx, meet));
}

export const completed = query({
  args: { since: v.optional(v.string()), before: v.optional(v.string()), ifNoneMatch: v.optional(v.string()) },
  handler: async (ctx, { since, before, ifNoneMatch }) => {
    requireIsoDate('since', since);
    requireIsoDate('before', before);
    if (since !== undefined && before !== undefined && before <= since) throw apiError(400, 'before must be after since');
    const meets = await completedMeetsStartingIn(ctx, since, before);
    return revalidated(meets.filter((meet) => !isPlaceholderMeet(meet)).map(toApiMeet), ifNoneMatch);
  },
});

async function completedMeetsStartingIn(ctx: QueryCtx, sinceInclusive: string | undefined, beforeExclusive: string | undefined) {
  return await readAll(
    ctx.db
      .query('meets')
      .withIndex('by_status_and_start_date', (q) => {
        const completedMeets = q.eq('status', 'completed');
        if (sinceInclusive !== undefined && beforeExclusive !== undefined) return completedMeets.gte('startDate', sinceInclusive).lt('startDate', beforeExclusive);
        if (sinceInclusive !== undefined) return completedMeets.gte('startDate', sinceInclusive);
        if (beforeExclusive !== undefined) return completedMeets.lt('startDate', beforeExclusive);
        return completedMeets;
      })
      .order('desc'),
    MEETS_MAX,
    'meets',
  );
}

export const MEET_NAMES_PAGE_SIZE = 500;
export const MAX_ATTENDANCE_MEETS = 8;

export const namesPage = query({
  args: {
    source: v.union(v.literal('results'), v.literal('registrations')),
    after: v.union(v.string(), v.null()),
    before: v.optional(v.string()),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, { source, after, before, limit }) => {
    const pageSize = limit ?? MEET_NAMES_PAGE_SIZE;
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > MEET_NAMES_PAGE_SIZE) {
      throw apiError(400, `limit must be a whole number from 1 to ${MEET_NAMES_PAGE_SIZE}`);
    }
    const meets: { meet: string; date: string | null }[] = [];
    const budget = meetPageBudget();
    let last = after;
    while (meets.length < pageSize) {
      const step = await nextMeetRow(ctx, source === 'results' ? 'lifting_results' : 'athletes', { after: last, before }, budget);
      if (step.kind === 'paused') return { json: JSON.stringify(meets), next: step.after };
      if (step.kind === 'end') return { json: JSON.stringify(meets), next: null };
      const { row } = step;
      meets.push({ meet: row.meet, date: 'date' in row ? row.date : null });
      last = row.meet;
    }
    return { json: JSON.stringify(meets), next: last };
  },
});

const entriesUnderSponsoredName = (ctx: QueryCtx, meet: string, limit: number) =>
  ctx.db
    .query('athletes')
    .withIndex('by_meet', (q) => q.gte('meet', `${meet}, `).lt('meet', `${meet},!`))
    .take(Math.min(limit, 1));

async function attendanceFacts(ctx: QueryCtx, meet: string, budget: DocumentBudget): Promise<AttendanceFacts | null> {
  const meetRows = await takeWithinBudget(budget, (limit) => meetsNamed(ctx, meet, Math.min(limit, MEET_ROWS_READ_PER_NAME)));
  if (meetRows === null) return null;
  const linked = await takeWithinBudget(budget, (limit) => linkedResultTitles(ctx, meet).take(limit));
  if (linked === null) return null;
  const titles = resultTitlesOf(meet, linked);
  const results = [];
  for (const title of titles) {
    const page = await takeWithinBudget(budget, (limit) =>
      ctx.db
        .query('lifting_results')
        .withIndex('by_meet', (q) => q.eq('meet', title))
        .take(limit),
    );
    if (page === null) return null;
    results.push(...page.filter((row) => isShownByDefault(row.federation)));
  }
  const registrations = await takeWithinBudget(budget, (limit) =>
    ctx.db
      .query('athletes')
      .withIndex('by_meet', (q) => q.eq('meet', meet))
      .take(limit),
  );
  if (registrations === null) return null;
  const scheduled = oldestMeetNamed(meet, meetRows);
  const nothingButEntries = scheduled === null && results.length === 0 && registrations.length > 0;
  const sponsored = nothingButEntries ? await takeWithinBudget(budget, (limit) => entriesUnderSponsoredName(ctx, meet, limit)) : [];
  if (sponsored === null) return null;
  return {
    meet,
    titles: titles.slice(1),
    results: results.map((row) => ({ ...apiRowOf(row), date: row.date })),
    registrations: new Set(registrations.map(rosterPersonKey)).size,
    scheduled,
    lacksItsSponsor: sponsored.length > 0,
  };
}

async function eachAttendance<Row>(ctx: QueryCtx, meets: readonly string[], documentBudget: number, rowsOf: (facts: AttendanceFacts) => Row[]): Promise<Row[]> {
  const budget: DocumentBudget = { left: documentBudget };
  const rows: Row[] = [];
  for (const meet of meets) {
    const facts = await attendanceFacts(ctx, meet, budget);
    if (facts === null) {
      throw apiError(413, tooLargeToRead(meets.length === 1 ? [meet] : meets), { max: documentBudget });
    }
    rows.push(...rowsOf(facts));
  }
  return rows;
}

export const attendanceRows = (ctx: QueryCtx, meets: readonly string[], documentBudget = DOCUMENTS_BEFORE_THE_OVERFLOW_PROBE): Promise<Attendance[]> =>
  eachAttendance(ctx, meets, documentBudget, (facts) => [attendanceOf(facts)]);

const attendanceYears = (ctx: QueryCtx, meets: readonly string[]): Promise<YearAttendance[]> =>
  eachAttendance(ctx, meets, DOCUMENTS_BEFORE_THE_OVERFLOW_PROBE, attendanceByYear);

export const attendance = query({
  args: { meets: v.array(v.string()), byYear: v.optional(v.boolean()) },
  handler: async (ctx, { meets, byYear }) => {
    if (meets.length > MAX_ATTENDANCE_MEETS) {
      throw apiError(400, `meets exceeds the ${MAX_ATTENDANCE_MEETS}-meet limit`);
    }
    return { json: JSON.stringify(byYear === true ? await attendanceYears(ctx, meets) : await attendanceRows(ctx, meets)) };
  },
});

export const namesMatching = query({
  args: { words: v.array(v.string()), exclude: v.optional(v.array(v.string())) },
  handler: async (ctx, { words, exclude = [] }) => {
    requireTextList('words', words, MAX_MATCHING_WORDS);
    if (exclude.length > 0) requireTextList('exclude', exclude, MAX_MATCHING_WORDS);
    const text = await readViewJsonAnyAge(ctx, MEET_NAMES_VIEW);
    if (text === null) throw apiError(503, 'the meet name index is being built; try again in a minute');
    return matchingMeetNames(parseMeetNames(text), words, exclude);
  },
});

export const details = query({
  args: { meet: v.string(), ifNoneMatch: v.optional(v.string()) },
  handler: async (ctx, { meet, ifNoneMatch }) => {
    requireNonEmpty('meet', meet);
    const row = await meetByName(ctx, meet);
    if (!row) throw apiError(404, 'meet not found');
    return revalidated(toApiMeet(row), ifNoneMatch);
  },
});

export const schedule = query({
  args: { meet: v.string(), ifNoneMatch: v.optional(v.string()) },
  handler: async (ctx, { meet, ifNoneMatch }) => {
    requireNonEmpty('meet', meet);
    const view = await readFreshView(ctx, meetKey(meet, 'schedule'));
    if (view) return await revalidatedText(view.etag, view.json, ifNoneMatch);
    return revalidated(await computeScheduleRows(ctx, meet), ifNoneMatch);
  },
});

export const athletes = query({
  args: { meet: v.string(), ifNoneMatch: v.optional(v.string()) },
  handler: async (ctx, { meet, ifNoneMatch }) => {
    requireNonEmpty('meet', meet);
    const view = await readFreshView(ctx, meetKey(meet, 'athletes'));
    if (view) return await revalidatedText(view.etag, view.json, ifNoneMatch);
    return revalidatedJson(await liveAthletesJson(ctx, meet), ifNoneMatch);
  },
});

export async function liveAthletesJson(ctx: QueryCtx, meet: string): Promise<string> {
  return JSON.stringify(plainRoster(await computeRoster(ctx, meet), meet));
}

export const athletesSessions = query({
  args: {
    meet: v.string(),
    sessionNumber: v.optional(v.number()),
    platform: v.optional(v.string()),
    ifNoneMatch: v.optional(v.string()),
  },
  handler: async (ctx, { meet, sessionNumber, platform, ifNoneMatch }) => {
    requireNonEmpty('meet', meet);
    if (sessionNumber !== undefined) {
      const sessionView = await readFreshView(ctx, meetSessionKey(meet, sessionNumber));
      if (sessionView) {
        if (platform === undefined) return await revalidatedText(sessionView.etag, sessionView.json, ifNoneMatch);
        return revalidated(narrowSessions(await sessionView.items(isSessionRow), sessionNumber, platform), ifNoneMatch);
      }
    }
    const view = await readFreshView(ctx, meetKey(meet, 'sessions'));
    if (view) {
      if (sessionNumber === undefined && platform === undefined) return await revalidatedText(view.etag, view.json, ifNoneMatch);
      return revalidated(narrowSessions(await view.items(isSessionRow), sessionNumber, platform), ifNoneMatch);
    }
    return revalidatedJson(await liveSessionsJson(ctx, meet, sessionNumber, platform), ifNoneMatch);
  },
});

export async function liveSessionsJson(
  ctx: QueryCtx,
  meet: string,
  sessionNumber: number | undefined,
  platform: string | undefined,
): Promise<string> {
  if (sessionNumber === undefined) {
    return JSON.stringify(athletesWithSessions(await computeRoster(ctx, meet), undefined, platform));
  }
  const [sessionAthletes, scheduleRows] = await Promise.all([
    sessionRosterDocs(ctx, meet, sessionNumber),
    computeScheduleRows(ctx, meet),
  ]);
  return JSON.stringify(athletesWithSessions(joinRoster(sessionAthletes, scheduleRows), sessionNumber, platform));
}

function closePackage(staticText: string, yearBests: unknown | undefined): string {
  return yearBests === undefined ? `${staticText}}` : `${staticText},"year_bests":${JSON.stringify(yearBests)}}`;
}

export const packageForMeet = premiumQuery('meets:packageForMeet', {
  args: {
    meet: v.string(),
    historyCutoffDate: v.optional(v.string()),
    include: v.optional(v.array(v.string())),
    ifNoneMatch: v.optional(v.string()),
  },
  handler: async (ctx, { meet, historyCutoffDate, include, ifNoneMatch }) => {
    requireNonEmpty('meet', meet);
    requireIsoDate('history_cutoff_date', historyCutoffDate);
    const sections = new Set(include ?? ['year_bests']);
    for (const section of sections) {
      if (section !== 'year_bests') throw apiError(400, `include section '${section}' is not supported`);
    }

    const wantBests = sections.has('year_bests');
    if (wantBests && historyCutoffDate === undefined) {
      throw apiError(400, 'history_cutoff_date is required for year_bests');
    }
    const bestsSince = wantBests && historyCutoffDate !== undefined ? addMonths(historyCutoffDate, 12) : undefined;

    const [staticView, timelinesView] = await Promise.all([
      readFreshView(ctx, meetKey(meet, 'package_static')),
      bestsSince === undefined ? Promise.resolve(null) : readFreshView(ctx, meetKey(meet, 'timelines')),
    ]);
    const timelinesUsable =
      timelinesView !== null && timelinesView.meta !== undefined && bestsSince !== undefined && timelinesView.meta <= bestsSince;

    if (staticView && (bestsSince === undefined || timelinesUsable)) {
      const [staticText, timelineItems] = await Promise.all([
        staticView.text(),
        bestsSince === undefined || timelinesView === null ? Promise.resolve(null) : timelinesView.items(isAnything),
      ]);
      let yearBests: unknown;
      if (wantBests) {
        if (timelineItems === null || bestsSince === undefined) {
          yearBests = [];
        } else {
          const { names, timelines } = readTimelinesView(timelineItems);
          yearBests = names.length > 0 ? yearBestsFromTimelines(names, timelines, bestsSince) : [];
        }
      }
      return revalidatedJson(closePackage(staticText, yearBests), ifNoneMatch);
    }

    if (staticView && bestsSince !== undefined) {
      const names = await rosterNames(ctx, meet);
      const [staticText, timelines] = await Promise.all([
        staticView.text(),
        names.length > 0 ? computeTimelines(ctx, names, bestsSince) : Promise.resolve([]),
      ]);
      const yearBests = names.length > 0 ? yearBestsFromTimelines(names, timelines, bestsSince) : [];
      return revalidatedJson(closePackage(staticText, yearBests), ifNoneMatch);
    }

    const meetRow = await meetByName(ctx, meet);
    if (!meetRow) throw apiError(404, 'meet not found');
    const apiMeet = toApiMeet(meetRow);
    const json = await livePackageJson(ctx, meet, apiMeet, bestsSince, wantBests);
    return revalidatedJson(json, ifNoneMatch);
  },
});

export async function livePackageJson(
  ctx: QueryCtx,
  meet: string,
  apiMeet: ReturnType<typeof toApiMeet>,
  bestsSince: string | undefined,
  wantBests: boolean,
  timelinesOf = computeTimelines,
): Promise<string> {
  const schedule = await computeScheduleRows(ctx, meet);
  const roster = await computeRoster(ctx, meet, schedule);
  let yearBests: unknown;
  if (wantBests) {
    const names = roster.map((a) => a.name);
    yearBests =
      bestsSince !== undefined && names.length > 0
        ? yearBestsFromTimelines(names, await timelinesOf(ctx, names, bestsSince), bestsSince)
        : [];
  }
  const staticText = packageStaticText(apiMeet, schedule, roster.map(packageAthlete), await computeMeetResults(ctx, meet));
  return closePackage(staticText, yearBests);
}
