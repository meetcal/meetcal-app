import * as Effect from 'effect/Effect';

import { isMinorAgeGroup, type AgeGroup, type MinorAgeGroup } from '@/lib/age-group';
import { accountAgeGroup, accountAgeGroupRecorded } from '@/lib/api/age-groups-api';
import { logged, loggedAs, storedText, storeJson } from '@/lib/device-storage';
import { attempting, bugsAsFailures } from '@/lib/effects';
import { isRecord } from '@/lib/is-record';
import { accountAgeConfirmed, accountAgeKnown, deviceAgeAwaited, deviceAgeGroup } from '@/lib/known-age';

export const ACCOUNT_AGE_KEY = '@account_age_group';

type Account = { userId: string; getToken: () => Promise<string | null> };

type LastSync = { userId: string; group: MinorAgeGroup | null; reported: MinorAgeGroup | null };

const minorOrNull = (value: unknown) => (isMinorAgeGroup(value) ? value : null);

function parsedSync(raw: string | null, userId: string): LastSync | null {
  if (raw === null) return null;
  const sync: unknown = JSON.parse(raw);
  if (!isRecord(sync) || sync.userId !== userId) return null;
  return { userId, group: minorOrNull(sync.group), reported: minorOrNull(sync.reported) };
}

const lastSyncOf = (userId: string) =>
  storedText(ACCOUNT_AGE_KEY).pipe(
    Effect.map((raw) => parsedSync(raw, userId)),
    bugsAsFailures,
    Effect.catch(loggedAs(null, '[age] could not read what this account was told', 'warn')),
  );

export function reportDue(device: AgeGroup | null, reported: MinorAgeGroup | null): AgeGroup | null {
  if (device === null) return null;
  if (device === 'adult') return reported === null ? null : 'adult';
  return device === reported ? null : device;
}

export const accountAgeSynced = Effect.fnUntraced(function* ({ userId, getToken }: Account) {
  const last = yield* lastSyncOf(userId);
  if (last) accountAgeKnown(userId, last.group);
  yield* deviceAgeAwaited;
  const device = deviceAgeGroup();
  const report = reportDue(device, last?.reported ?? null);
  const token = yield* attempting(getToken);
  const group = yield* report === null ? accountAgeGroup(token) : accountAgeGroupRecorded(token, report);
  accountAgeConfirmed(userId, group);
  const reported = report === null ? (last?.reported ?? null) : minorOrNull(report);
  yield* storeJson(ACCOUNT_AGE_KEY, { userId, group, reported }).pipe(Effect.catch(logged('[age] could not keep the account age group', 'warn')));
}, bugsAsFailures, Effect.catch(logged('[age] the account age group is not known yet; it is asked again later', 'warn')));
