import type { AthleteBests, AthleteMeetResult } from "@/data/types/athletes";
import { fetchApiYearBestsByNames } from "@/lib/api/results-api";
import { maxSuccessfulAttempt, uniqueAthleteNames } from "@/lib/athletes";
import { saveAthleteBestsBatch } from "@/lib/database/athlete-bests-store";
import {
  getHistoryCutoffDate,
  toMeetCalendarDate,
  YEAR_BESTS_YEARS,
} from "@/utils/dateTime";

type ResultRowLifts = Pick<
  AthleteMeetResult,
  "snatch_best" | "cj_best" | "total" | "snatch1" | "snatch2" | "snatch3" | "cj1" | "cj2" | "cj3"
>;

export function emptyBests(): AthleteBests {
  return { snatch_best: null, cj_best: null, total: null };
}

export function deriveRowBests(row: Partial<ResultRowLifts>): AthleteBests {
  const snatch = maxSuccessfulAttempt([row.snatch_best, row.snatch1, row.snatch2, row.snatch3]);
  const cj = maxSuccessfulAttempt([row.cj_best, row.cj1, row.cj2, row.cj3]);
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
  const recent = rows.filter((r) => {
    const day = toMeetCalendarDate(r.date);
    return !day || day >= cutoffDate;
  });
  return recent.length > 0 ? deriveBestsFromResults(recent) : deriveMostRecentMeetBests(rows);
}

function fromApiBests(row: { bestSnatch: number; bestCJ: number; bestTotal: number }): AthleteBests {
  return {
    snatch_best: row.bestSnatch > 0 ? row.bestSnatch : null,
    cj_best: row.bestCJ > 0 ? row.bestCJ : null,
    total: row.bestTotal > 0 ? row.bestTotal : null,
  };
}

export type AthleteBestsLookup = {
  answered: Record<string, AthleteBests>;
  unanswered: string[];
};

export async function lookUpAthleteBests(names: readonly string[]): Promise<AthleteBestsLookup> {
  const uniqueNames = uniqueAthleteNames(names);
  const answered: Record<string, AthleteBests> = {};
  if (uniqueNames.length === 0) return { answered, unanswered: [] };

  const bestsOrLatest = await fetchApiYearBestsByNames(uniqueNames, getHistoryCutoffDate(YEAR_BESTS_YEARS), {
    latestWhenEmpty: true,
  });
  const unanswered: string[] = [];
  for (const name of uniqueNames) {
    const row = bestsOrLatest[name];
    if (row) answered[name] = fromApiBests(row);
    else unanswered.push(name);
  }

  if (Object.keys(answered).length > 0) {
    try {
      await saveAthleteBestsBatch(answered);
    } catch (error) {
      console.warn("Could not store athlete bests:", error);
    }
  }
  return { answered, unanswered };
}
