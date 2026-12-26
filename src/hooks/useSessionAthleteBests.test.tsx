import type { AthleteBests, AthleteMeetResult, LiftResult } from "@/data/types/athletes";
import { bestsKey, type BestsOwner } from "@/lib/athletes";
import type { StoredAthleteBests } from "@/lib/database/athlete-bests-store";
import { useSessionAthleteBests } from "@/hooks/useSessionAthleteBests";
import { deferred, flushEffects } from "@/test-support/async";
import { itemAt } from "@/test-support/checked-access";
import { renderHook, renderTree } from "@/test-support/render";
import { act } from "react-test-renderer";

type YearBests = Record<string, { bestSnatch: number; bestCJ: number; bestTotal: number }>;

const mockYearBests = jest.fn<Promise<YearBests>, []>();
const mockHistory = jest.fn<Promise<Record<string, AthleteMeetResult[]>>, []>();
const mockAttempted = <A,>(work: () => Promise<A>) => jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(work);
jest.mock("@/lib/api/results-api", () => ({
  SMALL_ROWS_NAMES_CHUNK_SIZE: 100,
  yearBestsOf: (athletes: BestsOwner[]) =>
    mockAttempted(async () => jest.requireActual("@/test-support/athlete-bests").bestsByOwner(await mockYearBests(), athletes)),
}));
jest.mock("@/lib/database/athlete-history-store", () => ({
  cachedResults: () => mockAttempted(mockHistory),
}));

let mockStoredBug: Error | null = null;
let mockStored: () => Promise<Record<string, StoredAthleteBests>>;
jest.mock("@/lib/database/athlete-bests-store", () => ({
  ...jest.requireActual("@/lib/database/athlete-bests-store"),
  storedAthleteBests: (athletes: BestsOwner[]) => {
    if (mockStoredBug) throw mockStoredBug;
    return mockAttempted(async () => jest.requireActual("@/test-support/athlete-bests").bestsByOwner(await mockStored(), athletes));
  },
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

const ofMember = <T,>(byName: Record<string, T>) =>
  Object.fromEntries(Object.entries(byName).map(([name, bests]) => [bestsKey({ name, memberId: "1" }), bests]));

const jane = (bests: AthleteBests) => ofMember({ "Jane Lifter": bests });

beforeEach(() => {
  jest.resetAllMocks();
  mockHistory.mockResolvedValue({});
  mockStored = async () => ({});
  mockStoredBug = null;
});

const lifters = (...names: string[]) => names.map((name): LiftResult => ({ ...itemAt(roster, 0), name }));
const result = (name: string, best: number): AthleteMeetResult => ({
  event_id: "e", meet: "Meet", date: "2099-01-01", name, age: 25, body_weight: 70,
  snatch1: best, snatch2: null, snatch3: null, snatch_best: best,
  cj1: best, cj2: null, cj3: null, cj_best: best, total: best * 2,
});
const lifted = (best: number): AthleteBests => ({ snatch_best: best, cj_best: best, total: best * 2 });

it("shows stored bests first, then adds downloaded ones, while the request hangs", async () => {
  const history = deferred<Record<string, AthleteMeetResult[]>>();
  mockHistory.mockReturnValue(history.promise);
  mockYearBests.mockReturnValue(new Promise(() => {}));
  mockStored = async () => ({
    Fresh: { bests: lifted(80), fetchedAt: Date.now(), isFresh: true },
    Stale: { bests: lifted(70), fetchedAt: 0, isFresh: false },
  });
  const names = lifters("Fresh", "Stale", "Unstored");
  const shown = renderHook(() => useSessionAthleteBests(SESSION, names, true));
  await flushEffects();
  const none = { snatch_best: null, cj_best: null, total: null };
  expect(shown.current).toEqual(ofMember({ Fresh: lifted(80), Stale: lifted(70), Unstored: none }));

  history.resolve({ Unstored: [result("Unstored", 60)] });
  await flushEffects();
  expect(shown.current).toEqual(ofMember({ Fresh: lifted(80), Stale: lifted(70), Unstored: lifted(60) }));
});

it("never adds the previous session's downloaded bests to the next session", async () => {
  const history = deferred<Record<string, AthleteMeetResult[]>>();
  mockHistory.mockReturnValueOnce(history.promise);
  mockYearBests.mockReturnValue(new Promise(() => {}));
  const [first, second] = [lifters("First Session"), lifters("Second Session")];
  const shown = renderHook(() => useSessionAthleteBests(SESSION, first, true));
  await flushEffects();
  shown.rerender(() => useSessionAthleteBests(SESSION, second, true));
  history.resolve({ "First Session": [result("First Session", 60)] });
  await flushEffects();
  expect(Object.keys(shown.current)).toEqual([bestsKey({ name: "Second Session", memberId: "1" })]);
});

it("asks for nothing once it has closed while the stored bests are read", async () => {
  const stored = deferred<Record<string, StoredAthleteBests>>();
  mockStored = () => stored.promise;
  const names = lifters("Closed Early");
  const Session = () => {
    useSessionAthleteBests(SESSION, names, true);
    return null;
  };
  const tree = renderTree(<Session />);
  await flushEffects();
  act(() => tree.unmount());
  stored.resolve({});
  await flushEffects();
  expect(mockYearBests).not.toHaveBeenCalled();
});

it("reports a bug in the stored bests and shows none", async () => {
  const reported = jest.spyOn(console, "error").mockImplementation(() => {});
  mockStoredBug = new TypeError("not a function");
  const shown = renderHook(() => useSessionAthleteBests(SESSION, roster, true));
  await flushEffects();
  expect(reported).toHaveBeenCalledWith("Error loading athlete bests:", expect.any(TypeError));
  expect(shown.current).toEqual({});
});

it("asks for nothing while the reader is not subscribed, and clears the bests when a subscription lapses", async () => {
  mockYearBests.mockResolvedValue({ "Jane Subscribed": { bestSnatch: 95, bestCJ: 118, bestTotal: 213 } });
  const named = roster.map((athlete) => ({ ...athlete, name: "Jane Subscribed" }));
  const shown = renderHook(() => useSessionAthleteBests(SESSION, named, false));
  await flushEffects();
  expect(shown.current).toEqual({});
  expect(mockYearBests).not.toHaveBeenCalled();

  shown.rerender(() => useSessionAthleteBests(SESSION, named, true));
  await flushEffects();
  expect(shown.current).toEqual(ofMember({ "Jane Subscribed": { snatch_best: 95, cj_best: 118, total: 213 } }));

  shown.rerender(() => useSessionAthleteBests(SESSION, named, false));
  await flushEffects();
  expect(shown.current).toEqual({});
});

it("logs a failed request and shows no bests", async () => {
  const logged = jest.spyOn(console, "error").mockImplementation(() => {});
  const down = new Error("offline");
  mockYearBests.mockRejectedValue(down);
  const shown = renderHook(() => useSessionAthleteBests(SESSION, roster, true));
  await flushEffects();
  expect(logged).toHaveBeenCalledWith("Error loading athlete bests:", down);
  expect(shown.current).toEqual({});
});

it("shows downloaded bests while the request hangs, then the server's", async () => {
  const answer = deferred<YearBests>();
  mockYearBests.mockReturnValue(answer.promise);
  mockHistory.mockResolvedValue({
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
