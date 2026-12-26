import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import type { AtomRegistry } from "effect/reactivity/AtomRegistry";
import * as Result from "effect/Result";

import type { LiftResult } from "@/data/types/athletes";
import type { MeetName } from "@/data/types/meet";
import { freshRosterReplacesShown, isSnapshotFresh } from "@/lib/athletes";
import { viewAtom } from "@/lib/data/view-atom";
import { storedMeetData } from "@/lib/database/meet-data-reads";
import { meetAthletesSaved, storedRosterCurrent } from "@/lib/database/meet-data-saves";
import { isOfflineCopy } from "@/lib/database/meet-package-health";
import { packagePairRefreshed } from "@/lib/database/meet-package-pair";
import { losesRows } from "@/lib/database/meet-package-store";
import { captureClearEpoch, isClearRunning, waitForClears, wasClearedSince, type ClearEpoch } from "@/lib/database/offline-clears";
import { meetAthletesTag } from "@/lib/database/offline-store-index";
import { latestRoster, type RosterAnswer } from "@/lib/database/queries";
import { fetchSchedule, scheduleResource } from "@/lib/database/schedule-resource";
import { logged, loggedAs } from "@/lib/device-storage";
import { attempting, bugsAsFailures, bugsReported } from "@/lib/effects";
import { emptyLoadFailure, type LoadFailure } from "@/lib/load-failure";
import { isNetworkAvailable } from "@/lib/networkUtils";
import { showToast } from "@/lib/toast";
import type { Schedule } from "@/types/schedule";

const REFRESH_FAILED_MESSAGE = "Failed to refresh start list data. Please try again.";

export type StartListView = {
  athletes: LiftResult[];
  schedule: Schedule;
  loading: boolean;
  loadFailure: LoadFailure | null;
};

type Rows = Pick<StartListView, "athletes" | "schedule">;

const NO_ROWS: Rows = { athletes: [], schedule: [] };

type StoredCopy = Effect.Success<ReturnType<typeof storedCopy>>;

type Load = Effect.Effect<void, never, AtomRegistry>;

export type StartList = {
  view: Atom.Writable<StartListView>;
  loaded: Load;
  refreshed: Load;
};

const emptyView = (loading: boolean): StartListView => ({ athletes: [], schedule: [], loading, loadFailure: null });

const storedCopy = Effect.fnUntraced(function* (meet: MeetName) {
  const startedAt = captureClearEpoch();
  const [stored, schedule, isSavedTogether] = yield* Effect.all(
    [
      storedMeetData(meet).pipe(
        bugsReported("Reading the stored roster hit a bug"),
        Effect.catch(() => Effect.succeed(null)),
      ),
      attempting(() => scheduleResource.loadCached(meet)).pipe(
        Effect.catch(loggedAs(null, "Could not read the stored schedule", "warn")),
      ),
      isOfflineCopy(meet).pipe(Effect.catch(loggedAs(null, "Could not read whether the meet is saved for offline use", "warn"))),
    ],
    { concurrency: "unbounded" },
  );
  return {
    athletes: stored?.athletes ?? [],
    schedule: (stored?.hasPackage ? stored.schedule : schedule?.data) ?? [],
    athletesSyncedAt: stored?.athletesSyncedAt ?? 0,
    startedAt,
    isSavedTogether,
  };
});

const rosterKept = Effect.fnUntraced(function* (meet: MeetName, answer: RosterAnswer, shown: LiftResult[]) {
  if (answer.status === "unchanged") {
    yield* storedRosterCurrent(meet).pipe(
      bugsAsFailures,
      Effect.catch(logged("Could not mark the stored roster current", "warn")),
      Effect.forkDetach,
    );
    return shown;
  }
  if (!freshRosterReplacesShown(answer.value.length, shown.length)) return shown;
  yield* meetAthletesSaved(meet, answer.value, answer.tag).pipe(
    bugsAsFailures,
    Effect.catch(logged("Could not store the roster", "warn")),
    Effect.forkDetach,
  );
  return answer.value;
});

const rosterAsked = (meet: MeetName, tag: string | null) =>
  latestRoster(meet, tag).pipe(bugsReported("Asking for the roster hit a bug"));

const refreshFailed = Effect.sync(() => showToast({ type: "error", message: REFRESH_FAILED_MESSAGE }));

export const noStartList = (): StartList => ({ view: viewAtom(emptyView(false)), loaded: Effect.void, refreshed: Effect.void });

export function startListOf(meet: MeetName): StartList {
  const view = viewAtom(emptyView(true));
  const change = (next: Partial<StartListView>) => Atom.update(view, (current) => ({ ...current, ...next }));

  const isCleared = (startedAt: ClearEpoch) => isClearRunning(meet) || wasClearedSince(meet, startedAt);

  const shown = ({ athletes, schedule }: Rows, requestFailed: boolean) =>
    change({
      athletes,
      schedule,
      loadFailure: emptyLoadFailure({ shownCount: athletes.length, hasNetwork: true, requestFailed }),
      loading: false,
    });

  const shownWithoutStoring = Effect.fnUntraced(function* (kept: Rows, onFailure: Effect.Effect<void>) {
    yield* Effect.promise(() => waitForClears(meet));
    const askedAt = captureClearEpoch();
    const answers = yield* Effect.result(
      Effect.all([rosterAsked(meet, null), attempting(() => fetchSchedule(meet))], { concurrency: "unbounded" }),
    );
    if (Result.isFailure(answers) || answers.success[0].status !== "fresh") {
      yield* onFailure;
      return yield* shown(isCleared(askedAt) ? NO_ROWS : kept, true);
    }
    const [{ value: athletes }, schedule] = answers.success;
    const fresh = { athletes, schedule };
    yield* shown(!isCleared(askedAt) && losesRows(kept, fresh) ? kept : fresh, false);
  });

  const asked = Effect.fnUntraced(function* (stored: StoredCopy, onFailure: Effect.Effect<void>) {
    const { athletes, schedule, startedAt, isSavedTogether } = stored;
    if (!(yield* Effect.promise(isNetworkAvailable))) {
      yield* onFailure;
      const loadFailure = emptyLoadFailure({ shownCount: athletes.length, hasNetwork: false, requestFailed: false });
      return yield* change({ athletes, schedule, loadFailure, loading: false });
    }

    if (isCleared(startedAt)) return yield* shownWithoutStoring(NO_ROWS, onFailure);
    if (isSavedTogether === null) return yield* shownWithoutStoring(stored, onFailure);
    if (isSavedTogether) {
      const pair = yield* packagePairRefreshed(meet, startedAt).pipe(
        bugsReported("Refreshing the saved schedule and start list hit a bug"),
        Effect.catch(() => Effect.succeed(null)),
      );
      if (isCleared(startedAt)) return yield* shownWithoutStoring(NO_ROWS, onFailure);
      if (!pair) yield* onFailure;
      return yield* shown(pair ?? stored, !pair);
    }

    const tag = athletes.length > 0 ? yield* meetAthletesTag(meet) : null;
    const [roster, latestSchedule] = yield* Effect.all(
      [Effect.result(rosterAsked(meet, tag)), Effect.result(attempting(() => scheduleResource.revalidate(meet)))],
      { concurrency: "unbounded" },
    );
    if (isCleared(startedAt)) return yield* shownWithoutStoring(NO_ROWS, onFailure);
    const requestFailed = Result.isFailure(roster);
    if (requestFailed) yield* onFailure;
    const kept = requestFailed ? athletes : yield* rosterKept(meet, roster.success, athletes);
    yield* shown({ athletes: kept, schedule: Result.isSuccess(latestSchedule) ? latestSchedule.success.data : schedule }, requestFailed);
  });

  return {
    view,
    loaded: Effect.gen(function* () {
      yield* change({ loading: true, loadFailure: null });
      const stored = yield* storedCopy(meet);
      const { athletes, schedule, athletesSyncedAt } = stored;
      const hasAthletes = athletes.length > 0;
      yield* change({ athletes, schedule, loading: !hasAthletes });
      if (hasAthletes && schedule.length > 0 && isSnapshotFresh(athletesSyncedAt, Date.now())) return;
      yield* asked(stored, Effect.void);
    }),
    refreshed: storedCopy(meet).pipe(Effect.flatMap((stored) => asked(stored, refreshFailed))),
  };
}
