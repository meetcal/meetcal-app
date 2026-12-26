import type { Revalidated } from '../../convex/lib/etag';
import type { ApiCall } from '@/lib/api/transport';
import { taggedAnswer } from '@/test-support/json-transport-stub';
import { answer, installTransport } from '@/test-support/recording-transport';
import { athleteRow, PACKAGE_MEET } from '@/test-support/wire-rows';

type Row = Record<string, unknown>;

export type MeetServer = {
  schedule: (meet: string) => Row[] | Promise<Row[]>;
  roster: (meet: string) => Row[] | Promise<Row[]>;
  plainRoster: (meet: string) => Row[] | Promise<Row[]>;
  packageForMeet: (meet: string) => Revalidated | Promise<Revalidated>;
  history: (names: string[]) => Row[] | Promise<Row[]>;
};

const SCHEDULE_ROWS = [
  {
    date: '2026-06-20',
    sessions: [
      {
        session_id: 1,
        start_time: '09:00:00',
        weigh_in_time: '07:00:00',
        platforms: [{ platform: 'Red', weight_class: '89' }],
      },
    ],
  },
];

function packageOf(names: readonly string[], parts: Row = {}): Row {
  return {
    meet: PACKAGE_MEET,
    schedule: SCHEDULE_ROWS,
    athletes: names.map((name) => ({ ...athleteRow, member_id: name, name })),
    meet_results: [],
    year_bests: [],
    ...parts,
  };
}

export function taggedPackage(names: readonly string[], etag?: string, parts?: Row): Revalidated {
  return taggedAnswer(packageOf(names, parts), etag);
}

export function installMeetServer(overrides: Partial<MeetServer> = {}, { retryReads = true } = {}) {
  const server: MeetServer = {
    schedule: () => SCHEDULE_ROWS,
    roster: () => [],
    plainRoster: () => [],
    packageForMeet: () => taggedPackage([]),
    history: () => [],
    ...overrides,
  };
  const respond = async (call: ApiCall): Promise<unknown> => {
    const meet = String(call.args.meet);
    switch (call.fn) {
      case 'meets:schedule':
        return answer(await server.schedule(meet))(call);
      case 'meets:athletesSessions':
        return answer(await server.roster(meet))(call);
      case 'meets:athletes':
        return answer(await server.plainRoster(meet))(call);
      case 'meets:packageForMeet':
        return server.packageForMeet(meet);
      case 'results:byNames':
        return answer(await server.history(call.args.names as string[]))(call);
      default:
        throw new Error(`unexpected call to ${call.fn}`);
    }
  };
  const { dataCalls } = installTransport(respond, undefined, { retryReads });
  return {
    asked: () => dataCalls().map((call) => call.fn),
    packageTags: () =>
      dataCalls()
        .filter((call) => call.fn === 'meets:packageForMeet')
        .map((call) => call.args.ifNoneMatch),
    historyBatches: () =>
      dataCalls()
        .filter((call) => call.fn === 'results:byNames')
        .map((call) => call.args.names as string[]),
  };
}
