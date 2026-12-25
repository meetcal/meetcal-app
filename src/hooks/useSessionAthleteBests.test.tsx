import type { AthleteBests, LiftResult } from "@/data/types/athletes";
import { useSessionAthleteBests } from "@/hooks/useSessionAthleteBests";
import { fetchApiYearBestsByNames } from "@/lib/api/results-api";
import { getAllCachedLiftingResultsForAthletes } from "@/lib/database/athlete-history-store";
import { deferred, flushEffects } from "@/test-support/async";
import { renderHook } from "@/test-support/render";

jest.mock("@/lib/api/results-api", () => ({
  SMALL_ROWS_NAMES_CHUNK_SIZE: 100,
  fetchApiYearBestsByNames: jest.fn(),
}));
jest.mock("@/lib/database/athlete-history-store", () => ({
  getAllCachedLiftingResultsForAthletes: jest.fn(),
}));

const SESSION = { meetId: "Test Meet", sessionNumber: 1, platform: "Red" };

const roster: LiftResult[] = [
  {
    memberId: "1",
    name: "Jane Lifter",
    age: 25,
    club: "Club",
    gender: "Women",
    weightClass: "71",
    entryTotal: 200,
    adaptive: false,
  },
];

const jane = (bests: AthleteBests) => ({ "Jane Lifter": bests });

it("shows downloaded bests while the request hangs, then the server's", async () => {
  const answer = deferred<Awaited<ReturnType<typeof fetchApiYearBestsByNames>>>();
  jest.mocked(fetchApiYearBestsByNames).mockReturnValue(answer.promise);
  jest.mocked(getAllCachedLiftingResultsForAthletes).mockResolvedValue({
    "Jane Lifter": [
      {
        event_id: "e", meet: "Meet", date: "2099-01-01", name: "Jane Lifter", age: 25, body_weight: 70,
        snatch1: 88, snatch2: 92, snatch3: -95, snatch_best: 92,
        cj1: 110, cj2: 114, cj3: null, cj_best: 114, total: 206,
      },
    ],
  });

  const shown = renderHook(() => useSessionAthleteBests(SESSION, roster, true));
  await flushEffects();
  expect(shown.current).toEqual(jane({ snatch_best: 92, cj_best: 114, total: 206 }));

  answer.resolve({ "Jane Lifter": { bestSnatch: 95, bestCJ: 118, bestTotal: 213 } });
  await flushEffects();
  expect(shown.current).toEqual(jane({ snatch_best: 95, cj_best: 118, total: 213 }));
});
