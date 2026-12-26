import type { AthleteBests, AthleteMeetResult } from "@/data/types/athletes";
import { hasNamesakes } from "../../convex/lib/lifterKeys";
import { attemptsOf, maxSuccessfulAttempt } from "@/lib/athletes";
import {
  getHistoryCutoffDate,
  toMeetCalendarDate,
  YEAR_BESTS_YEARS,
} from "@/utils/dateTime";

type ResultRowLifts = Pick<
  AthleteMeetResult,
  "snatch_best" | "cj_best" | "total" | "snatch1" | "snatch2" | "snatch3" | "cj1" | "cj2" | "cj3"
>;

export function bestWeights(snatch: number, cleanJerk: number, total: number): AthleteBests {
  return { snatch_best: snatch > 0 ? snatch : null, cj_best: cleanJerk > 0 ? cleanJerk : null, total: total > 0 ? total : null };
}

export function emptyBests(): AthleteBests {
  return { snatch_best: null, cj_best: null, total: null };
}

export function deriveRowBests(row: Partial<ResultRowLifts>): AthleteBests {
  const snatch = maxSuccessfulAttempt([row.snatch_best, ...attemptsOf(row, "snatch")]);
  const cj = maxSuccessfulAttempt([row.cj_best, ...attemptsOf(row, "cj")]);
  let total: number | null;
  if (typeof row.total === "number") {
    total = row.total > 0 ? row.total : null;
  } else {
    total = snatch != null && cj != null ? snatch + cj : null;
  }
  return { snatch_best: snatch, cj_best: cj, total };
}

function maxNullable(a: number | null, b: number | null): number | null {
  if (a == null) return b;
  if (b == null) return a;
  return Math.max(a, b);
}

export function deriveBestsFromResults(rows: readonly Partial<ResultRowLifts>[]): AthleteBests {
  let bests = emptyBests();
  for (const row of rows) {
    const next = deriveRowBests(row);
    bests = {
      snatch_best: maxNullable(bests.snatch_best, next.snatch_best),
      cj_best: maxNullable(bests.cj_best, next.cj_best),
      total: maxNullable(bests.total, next.total),
    };
  }
  return bests;
}

export function deriveMostRecentMeetBests(rows: readonly AthleteMeetResult[]): AthleteBests {
  if (rows.length === 0) return emptyBests();
  const latest = rows.reduce((newest, r) => ((r.date ?? "") > (newest.date ?? "") ? r : newest));
  return deriveBestsFromResults(
    rows.filter((r) => r.date === latest.date && r.meet === latest.meet),
  );
}

export function deriveDownloadedBests(
  rows: readonly AthleteMeetResult[],
  cutoffDate: string = getHistoryCutoffDate(YEAR_BESTS_YEARS),
): AthleteBests {
  if (hasNamesakes(rows)) return emptyBests();
  const recent = rows.filter((r) => {
    const day = toMeetCalendarDate(r.date);
    return !day || day >= cutoffDate;
  });
  return recent.length > 0 ? deriveBestsFromResults(recent) : deriveMostRecentMeetBests(rows);
}
