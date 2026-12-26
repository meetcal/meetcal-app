import * as Effect from 'effect/Effect';

import { isRecord } from '@/lib/is-record';
import { MeetName } from '@/data/types/meet';
import type { AthleteBests, AthleteMeetResult } from '@/data/types/athletes';
import { normalizeAthleteName } from '@/lib/athletes';
import { type ApiMeetPackage } from '@/lib/api/meet-package-api';
import { createWriteChain, inTurn } from '@/lib/data/write-chain';
import { logged, loggedAs, removeStored, storedText, storeJson } from '@/lib/device-storage';
import { stableSerialize } from '@/lib/data/mutable-resource';
import { storedPackageEtags } from './package-etags';

type PackageBests = { snatch_best: number | null; cj_best: number | null; total: number | null };

export function namesWithChangedPackageData(input: {
  results: readonly AthleteMeetResult[];
  storedResults: readonly AthleteMeetResult[];
  yearBests: Readonly<Record<string, PackageBests>>;
  storedBests: Readonly<Record<string, { bests: AthleteBests }>>;
}): Set<string> {
  const rowsByName = (rows: readonly AthleteMeetResult[]) => {
    const byName = new Map<string, string[]>();
    for (const row of rows) {
      const name = normalizeAthleteName(row.name);
      if (!name) continue;
      const list = byName.get(name) ?? [];
      list.push(stableSerialize(row));
      byName.set(name, list);
    }
    const joined = new Map<string, string>();
    for (const [name, list] of byName) joined.set(name, list.sort().join('\n'));
    return joined;
  };
  const fresh = rowsByName(input.results);
  const stored = rowsByName(input.storedResults);
  const changed = new Set<string>();
  for (const [name, rows] of fresh) if (stored.get(name) !== rows) changed.add(name);
  for (const name of stored.keys()) if (!fresh.has(name)) changed.add(name);

  const storedBestsByName = new Map<string, AthleteBests>();
  for (const [name, entry] of Object.entries(input.storedBests)) {
    storedBestsByName.set(normalizeAthleteName(name), entry.bests);
  }
  for (const [name, bests] of Object.entries(input.yearBests)) {
    const normalized = normalizeAthleteName(name);
    if (!normalized) continue;
    const before = storedBestsByName.get(normalized);
    if (
      !before ||
      before.snatch_best !== bests.snatch_best ||
      before.cj_best !== bests.cj_best ||
      before.total !== bests.total
    ) {
      changed.add(normalized);
    }
  }
  return changed;
}

const PACKAGE_BESTS_KEY = '@meet_package_year_bests_v1';

type BestsSnapshot = Record<string, [number, number, number]>;

const packageBestsWrites = createWriteChain();

function isBestsSnapshot(value: unknown): value is BestsSnapshot {
  if (!isRecord(value)) return false;
  return Object.values(value).every(
    (row) =>
      Array.isArray(row) &&
      row.length === 3 &&
      row.every((n) => typeof n === 'number' && Number.isFinite(n)),
  );
}

function parsePackageBestsSnapshots(raw: string): Record<string, BestsSnapshot> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return {};
    const out: Record<string, BestsSnapshot> = {};
    for (const [meet, snapshot] of Object.entries(parsed)) {
      if (isBestsSnapshot(snapshot)) out[meet] = snapshot;
    }
    return out;
  } catch {
    return {};
  }
}

const storedSnapshots = storedText(PACKAGE_BESTS_KEY).pipe(Effect.map((raw) => (raw ? parsePackageBestsSnapshots(raw) : {})));

function bestsByName(snapshot: BestsSnapshot): Record<string, { bests: AthleteBests }> {
  const byName: Record<string, { bests: AthleteBests }> = {};
  for (const [name, [snatch, cj, total]] of Object.entries(snapshot)) {
    byName[name] = {
      bests: { snatch_best: snatch || null, cj_best: cj || null, total: total || null },
    };
  }
  return byName;
}

export const meetsWithYearBests = storedSnapshots.pipe(Effect.map((snapshots) => Object.keys(snapshots)));

export const storedYearBests = (meet: MeetName) =>
  storedSnapshots.pipe(
    Effect.map((snapshots) => (snapshots[meet] ? bestsByName(snapshots[meet]) : null)),
    Effect.catch(loggedAs(null, 'Could not read the package year bests:', 'warn')),
  );

const etagsUnlessUnreadable = storedPackageEtags.pipe(
  Effect.catch(loggedAs(null, "Keeping every meet's year bests; the package etags could not be read:", 'warn')),
);

const snapshotReplaced = Effect.fnUntraced(function* (meet: MeetName, snapshot: BestsSnapshot) {
  const [current, etags] = yield* Effect.all([storedSnapshots, etagsUnlessUnreadable], { concurrency: 'unbounded' });
  const next: Record<string, BestsSnapshot> = {};
  for (const [other, value] of Object.entries(current)) {
    if (other !== meet && (etags === null || etags[other] !== undefined)) next[other] = value;
  }
  next[meet] = snapshot;
  yield* storeJson(PACKAGE_BESTS_KEY, next);
});

export function yearBestsSaved(meet: MeetName, yearBests: Readonly<Record<string, PackageBests>>) {
  const snapshot: BestsSnapshot = {};
  for (const [name, bests] of Object.entries(yearBests)) {
    snapshot[normalizeAthleteName(name)] = [bests.snatch_best ?? 0, bests.cj_best ?? 0, bests.total ?? 0];
  }
  return inTurn(packageBestsWrites, snapshotReplaced(meet, snapshot)).pipe(
    Effect.catch(logged('Could not record the package year bests:', 'warn')),
  );
}

const meetSnapshotRemoved = Effect.fnUntraced(function* (meet: MeetName) {
  const snapshots = yield* storedSnapshots;
  if (!snapshots[meet]) return;
  delete snapshots[meet];
  yield* storeJson(PACKAGE_BESTS_KEY, snapshots);
});

export const meetYearBestsForgotten = (meet: MeetName) =>
  inTurn(packageBestsWrites, meetSnapshotRemoved(meet)).pipe(Effect.catch(logged("Could not forget a meet's year bests:", 'warn')));

export const yearBestsForgotten = inTurn(packageBestsWrites, removeStored(PACKAGE_BESTS_KEY));

export function packageYearBests(pkg: ApiMeetPackage): Record<string, PackageBests> {
  const yearBests: Record<string, PackageBests> = {};
  for (const [name, bests] of Object.entries(pkg.year_bests_by_name ?? {})) {
    const row = {
      snatch_best: bests.best_snatch > 0 ? bests.best_snatch : null,
      cj_best: bests.best_cj > 0 ? bests.best_cj : null,
      total: bests.best_total > 0 ? bests.best_total : null,
    };
    if (row.snatch_best !== null || row.cj_best !== null || row.total !== null) {
      yearBests[name] = row;
    }
  }
  return yearBests;
}
