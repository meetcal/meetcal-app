import * as Effect from 'effect/Effect';

import { isAgeGroup, isMinorAgeGroup, type KnownAgeGroup, type MinorAgeGroup } from '@/lib/age-group';
import { accountAgeGroup, accountAgeGroupRecorded } from '@/lib/api/age-groups-api';
import { decoding, logged, loggedAs, storedText, storeJson } from '@/lib/device-storage';
import { attempting, bugsAsFailures } from '@/lib/effects';
import { isRecord } from '@/lib/is-record';
import { accountAgeConfirmed, accountAgeKnown, deviceAgeAwaited, deviceAgeGroup, lastAccountAgeKnown } from '@/lib/known-age';

export const ACCOUNT_AGE_KEY = '@account_age_group';

type Account = { userId: string; getToken: () => Promise<string | null> };

type AccountAge = { group: MinorAgeGroup | null; reported: KnownAgeGroup | null };

type StoredAges = { lastUserId: string | null; accounts: Record<string, AccountAge> };

const NOTHING_STORED: StoredAges = { lastUserId: null, accounts: {} };

function parsedAges(raw: string | null): StoredAges {
  if (raw === null) return NOTHING_STORED;
  const stored: unknown = JSON.parse(raw);
  if (!isRecord(stored) || !isRecord(stored.accounts)) return NOTHING_STORED;
  const accounts = Object.entries(stored.accounts).flatMap(([userId, age]): [string, AccountAge][] =>
    isRecord(age) ? [[userId, { group: isMinorAgeGroup(age.group) ? age.group : null, reported: isAgeGroup(age.reported) ? age.reported : null }]] : [],
  );
  return { lastUserId: typeof stored.lastUserId === 'string' ? stored.lastUserId : null, accounts: Object.fromEntries(accounts) };
}

const storedAges = storedText(ACCOUNT_AGE_KEY).pipe(
  Effect.flatMap((raw) =>
    decoding(() => parsedAges(raw)).pipe(Effect.catch(loggedAs(NOTHING_STORED, '[age] what the accounts here were told is unreadable', 'warn'))),
  ),
);

const ageStored = Effect.fnUntraced(function* (userId: string, age: AccountAge) {
  const { accounts } = yield* storedAges;
  yield* storeJson(ACCOUNT_AGE_KEY, { lastUserId: userId, accounts: { ...accounts, [userId]: age } });
}, Effect.catch(logged('[age] could not keep the account age group', 'warn')));

export const lastAccountAgeLoaded: Effect.Effect<void> = Effect.gen(function* () {
  const { lastUserId, accounts } = yield* storedAges;
  if (lastUserId !== null) lastAccountAgeKnown(lastUserId, accounts[lastUserId]?.group ?? null);
}).pipe(Effect.catch(logged('[age] could not read the last account age group', 'warn')));

export const accountAgeCleared = Effect.fnUntraced(function* (userId: string) {
  const { lastUserId, accounts } = yield* storedAges;
  if (accounts[userId] === undefined) return;
  const { [userId]: _deleted, ...others } = accounts;
  yield* storeJson(ACCOUNT_AGE_KEY, { lastUserId: lastUserId === userId ? null : lastUserId, accounts: others });
});

export function reportDue(device: KnownAgeGroup | null, { group, reported }: AccountAge): KnownAgeGroup | null {
  if (device === 'adult') return group === null ? null : 'adult';
  return device === null || device === group || device === reported ? null : device;
}

export const accountAgeSynced = Effect.fnUntraced(function* ({ userId, getToken }: Account) {
  const last = (yield* storedAges).accounts[userId];
  if (last) accountAgeKnown(userId, last.group);
  yield* deviceAgeAwaited;
  const device = deviceAgeGroup();
  const token = yield* attempting(getToken);
  const onServer = yield* accountAgeGroup(token);
  const report = reportDue(device, { group: onServer, reported: last?.reported ?? null });
  const group = report === null ? onServer : yield* accountAgeGroupRecorded(token, report);
  accountAgeConfirmed(userId, group);
  const reported = device !== null && device === onServer ? device : (report ?? last?.reported ?? null);
  yield* ageStored(userId, { group, reported });
}, bugsAsFailures, Effect.catch(logged('[age] the account age group is not known yet; it is asked again later', 'warn')));
