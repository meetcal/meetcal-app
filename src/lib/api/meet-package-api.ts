import * as Effect from 'effect/Effect';

import { MeetName } from '@/data/types/meet';
import { parseNamedBests, type ApiYearBests } from '@/lib/api/api-athlete-mappers';
import { readApiMeet, readPackageSchedule, type ApiMeet, type ApiScheduleRow } from '@/lib/api/api-meet-mappers';
import { assertArray, assertHasFields } from '@/lib/api/api-validators';
import { usableEtag } from '@/lib/api/http-cache';
import { readConditional } from '@/lib/api/revalidated-reads';
import { reading, requested } from '@/lib/api/meetcal-api';

export type ApiMeetPackage = {
  meet: ApiMeet;
  schedule: ApiScheduleRow[];
  athletes: unknown[];
  meet_results: unknown[];
  year_bests_by_name?: Record<string, ApiYearBests>;
};

export const MEET_PACKAGE_TIMEOUT_MS = 14000;

const MEET_PACKAGE_FIELDS = ['meet', 'schedule', 'athletes', 'meet_results'];

export const MEET_PACKAGE_INCLUDE = ['year_bests'] as const;

const PACKAGE_PATH = '/meets/package';

export type FreshMeetPackage = { etag: string | null; package: ApiMeetPackage };

type ConditionalMeetPackage = ({ status: 'fresh' } & FreshMeetPackage) | { status: 'not_modified' };

function readFreshPackage(answer: ReturnType<typeof readConditional>): FreshMeetPackage {
  if (answer.status === 'unchanged') throw new Error(`${PACKAGE_PATH} answered without a body`);
  const pkg = assertHasFields(answer.body, PACKAGE_PATH, MEET_PACKAGE_FIELDS);
  const built: ApiMeetPackage = {
    meet: readApiMeet(pkg.meet, `${PACKAGE_PATH}.meet`),
    schedule: readPackageSchedule(pkg.schedule, `${PACKAGE_PATH}.schedule`),
    athletes: assertArray(pkg.athletes, `${PACKAGE_PATH}.athletes`),
    meet_results: assertArray(pkg.meet_results, `${PACKAGE_PATH}.meet_results`),
  };
  if ('year_bests' in pkg) {
    const byName: Record<string, ApiYearBests> = {};
    const rows = assertArray(pkg.year_bests, `${PACKAGE_PATH}.year_bests`);
    for (const { name, bests } of parseNamedBests(rows, `${PACKAGE_PATH}.year_bests`)) {
      byName[name] = bests;
    }
    built.year_bests_by_name = byName;
  }
  return { etag: usableEtag(answer.etag), package: built };
}

const packageRequested = (meet: MeetName, historyCutoffDate: string, ifNoneMatch?: string) =>
  requested(
    {
      path: PACKAGE_PATH,
      fn: 'meets:packageForMeet',
      kind: 'query',
      args: { meet, historyCutoffDate, include: [...MEET_PACKAGE_INCLUDE], ifNoneMatch },
      conditional: true,
    },
    MEET_PACKAGE_TIMEOUT_MS,
  );

export const freshMeetPackage = (meet: MeetName, historyCutoffDate: string) =>
  packageRequested(meet, historyCutoffDate).pipe(
    Effect.flatMap((body) => reading(() => readFreshPackage(readConditional(body, PACKAGE_PATH)))),
  );

export const meetPackageUnlessUnchanged = (meet: MeetName, historyCutoffDate: string, storedEtag: string) =>
  packageRequested(meet, historyCutoffDate, storedEtag).pipe(
    Effect.flatMap((body) =>
      reading((): ConditionalMeetPackage => {
        const answer = readConditional(body, PACKAGE_PATH);
        if (answer.status === 'unchanged' && answer.etag === storedEtag) return { status: 'not_modified' };
        return { status: 'fresh', ...readFreshPackage(answer) };
      }),
    ),
  );
