import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';

import { meetTimeZoneOrNull } from '@/data/meets/config';
import type { MeetName } from '@/data/types/meet';
import { getServerClockSample, MAX_PLAUSIBLE_CLOCK_SKEW_MS, type ServerClockSample } from '@/lib/api/server-clock';
import { exactAlarmsFromStatus, exactAlarmStatus } from '@/lib/exact-alarms';
import { logged, loggedAs } from '@/lib/device-storage';
import { bugsAsFailures } from '@/lib/effects';
import { devLog } from '@/lib/logger';
import { storedScheduleOrEmpty } from '@/lib/database/meet-data-reads';
import {
  notificationsAllowed,
  reminderPreference,
  type RemindersPolicy,
  resolveRemindersPolicy,
} from '@/lib/reminder-preference';
import { buildSessionScheduleLookup, withScheduleTimes } from '@/lib/saved-schedule-lookup';
import type { SavedSession } from '@/lib/saved-sessions-store';
import { utcCalendarDate } from '@/utils/dateTime';
import type { Schedule as ScheduleType } from '@/types/schedule';
import {
  notificationCancelled,
  notificationScheduled,
  scheduledNotifications,
  type ScheduledNotificationSummary,
} from '@/utils/notifications';
import { sessionStartMs } from '@/utils/timezone';
import { Platform } from 'react-native';

export const NOTIFICATION_LEAD_MS = 60 * 60 * 1000;

export const SESSION_REMINDER_KIND = 'session-reminder';

const PAST_DATE_SLACK_DAYS = 1;

export const MAX_PENDING_REMINDERS = 60;
const IOS_NOTIFICATION_LIMIT = 64;

export function reminderTriggerDate(sessionStart: Date): Date {
  return new Date(sessionStart.getTime() - NOTIFICATION_LEAD_MS);
}

const REMINDER_FIRE_TOLERANCE_MS = 60 * 1000;

export const REMINDER_CLOCK_SAMPLE_MAX_AGE_MS = 60 * 60 * 1000;

export function reminderClockSkewMs(
  sample: ServerClockSample | null,
  deviceNowMs: number = Date.now(),
): number | null {
  if (!sample || !Number.isFinite(sample.skewMs)) return null;
  const ageMs = deviceNowMs - sample.sampledAt;
  if (ageMs < 0 || ageMs > REMINDER_CLOCK_SAMPLE_MAX_AGE_MS) return null;
  if (Math.abs(sample.skewMs) > MAX_PLAUSIBLE_CLOCK_SKEW_MS) {
    devLog('Session reminders: device clock is off by', sample.skewMs, 'ms; correcting for it');
  }
  return sample.skewMs;
}

export interface DesiredReminder {
  session: SavedSession;
  triggerAtMs: number;
  fireAtMs: number;
  skewUnknown?: boolean;
}

export interface ScheduledReminder {
  id: string;
  triggerAtMs: number | null;
  fireAtMs?: number | null;
  exact?: boolean | null;
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function toScheduledReminders(
  notifications: readonly ScheduledNotificationSummary[],
): ScheduledReminder[] {
  const reminders: ScheduledReminder[] = [];
  for (const { identifier, data } of notifications) {
    const isReminder =
      data.kind === SESSION_REMINDER_KIND ||
      (data.kind === undefined && data.identifier === identifier);
    if (!isReminder) continue;
    reminders.push({
      id: identifier,
      triggerAtMs: finiteOrNull(data.triggerAtMs),
      fireAtMs: finiteOrNull(data.fireAtMs),
      exact: typeof data.exact === 'boolean' ? data.exact : null,
    });
  }
  return reminders;
}

export interface ReminderPlanInput {
  policy: RemindersPolicy;
  scheduled: readonly ScheduledReminder[];
  savedIds: ReadonlySet<string>;
  desired: ReadonlyMap<string, DesiredReminder>;
  unresolvedIds: ReadonlySet<string>;
  exactAlarms?: boolean | null;
  armedIds?: ReadonlySet<string> | null;
}

export interface ReminderPlan {
  cancel: string[];
  schedule: DesiredReminder[];
}

export function planReminderSync({
  policy,
  scheduled,
  savedIds,
  desired,
  unresolvedIds,
  exactAlarms = null,
  armedIds = null,
}: ReminderPlanInput): ReminderPlan {
  if (policy === 'off') {
    return { cancel: scheduled.map((reminder) => reminder.id), schedule: [] };
  }

  const cancel: string[] = [];
  const pending = new Map<string, ScheduledReminder>();
  for (const reminder of scheduled) {
    if (!savedIds.has(reminder.id)) {
      cancel.push(reminder.id);
      continue;
    }
    if (policy === 'unknown' || unresolvedIds.has(reminder.id)) continue;
    if (!desired.has(reminder.id)) {
      cancel.push(reminder.id);
      continue;
    }
    pending.set(reminder.id, reminder);
  }
  if (policy === 'unknown') return { cancel, schedule: [] };

  const schedule: DesiredReminder[] = [];
  for (const [id, reminder] of desired) {
    const current = pending.get(id);
    if (current && current.triggerAtMs === reminder.triggerAtMs) {
      const firesAt = current.fireAtMs ?? current.triggerAtMs;
      const exactnessChanged = exactAlarms !== null && (current.exact ?? null) !== exactAlarms;
      if (exactnessChanged && !reminder.skewUnknown) {
        schedule.push(reminder);
        continue;
      }
      if (reminder.skewUnknown || Math.abs(firesAt - reminder.fireAtMs) <= REMINDER_FIRE_TOLERANCE_MS) {
        const alarmMayBeLost = armedIds !== null && !armedIds.has(id);
        if (exactnessChanged || alarmMayBeLost) schedule.push({ ...reminder, fireAtMs: firesAt });
        continue;
      }
    }
    schedule.push(reminder);
  }
  return { cancel, schedule };
}

export interface ReminderSyncDeps {
  now: () => Date;
  permissionGranted?: Effect.Effect<boolean, Error>;
  clockSkewMs?: () => number | null;
  timeZoneFor: (meet: MeetName) => Effect.Effect<string | null, Error>;
  readSchedule: (meet: MeetName) => Effect.Effect<ScheduleType, Error>;
  exactAlarms?: Effect.Effect<boolean | null, Error>;
  armedReminders?: () => Set<string> | null;
}

const armedSinceAppStart = new Set<string>();

export const defaultReminderSyncDeps: ReminderSyncDeps = {
  now: () => new Date(),
  permissionGranted: notificationsAllowed,
  clockSkewMs: () => reminderClockSkewMs(getServerClockSample()),
  timeZoneFor: meetTimeZoneOrNull,
  readSchedule: storedScheduleOrEmpty,
  exactAlarms: exactAlarmStatus.pipe(Effect.map(exactAlarmsFromStatus)),
  armedReminders: () => (Platform.OS === 'android' ? armedSinceAppStart : null),
};

function pastDateCutoff(now: Date): string {
  return utcCalendarDate(new Date(now.getTime() - PAST_DATE_SLACK_DAYS * 24 * 60 * 60 * 1000));
}

const NO_SCHEDULE: ScheduleType = [];

export const desiredReminders = Effect.fnUntraced(function* (sessions: readonly SavedSession[], deps: ReminderSyncDeps) {
  const desired = new Map<string, DesiredReminder>();
  const unresolvedIds = new Set<string>();
  const sampledSkewMs = deps.clockSkewMs ? deps.clockSkewMs() : 0;
  const skewUnknown = sampledSkewMs === null;
  const skewMs = sampledSkewMs ?? 0;
  const nowMs = deps.now().getTime() + skewMs;
  const cutoff = pastDateCutoff(new Date(nowMs));

  const byMeet = new Map<MeetName, SavedSession[]>();
  for (const session of sessions) {
    const group = byMeet.get(session.meet);
    if (group) group.push(session);
    else byMeet.set(session.meet, [session]);
  }

  for (const [meet, meetSessions] of byMeet) {
    const schedule = yield* deps.readSchedule(meet).pipe(bugsAsFailures, Effect.catch(() => Effect.succeed(NO_SCHEDULE)));
    const lookup = schedule.length > 0 ? buildSessionScheduleLookup(schedule) : null;
    const timedSessions = meetSessions.map((saved) => withScheduleTimes(saved, lookup));
    if (timedSessions.every((session) => session.date && session.date < cutoff)) {
      if (skewUnknown) for (const session of timedSessions) unresolvedIds.add(session.id);
      continue;
    }

    const timeZone = yield* deps.timeZoneFor(meet).pipe(
      bugsAsFailures,
      Effect.catch(loggedAs(null, 'Session reminders: meet zone unavailable', 'warn')),
    );

    for (const session of timedSessions) {
      const startMs = sessionStartMs(session, timeZone);
      if (startMs === null) {
        unresolvedIds.add(session.id);
        continue;
      }
      const triggerAtMs = reminderTriggerDate(new Date(startMs)).getTime();
      if (triggerAtMs > nowMs) {
        desired.set(session.id, {
          session,
          triggerAtMs,
          fireAtMs: triggerAtMs - skewMs,
          ...(skewUnknown ? { skewUnknown: true } : {}),
        });
      } else if (skewUnknown) {
        unresolvedIds.add(session.id);
      }
    }
  }
  if (desired.size > MAX_PENDING_REMINDERS) {
    const soonest = [...desired.values()]
      .sort((a, b) => a.triggerAtMs - b.triggerAtMs)
      .slice(0, MAX_PENDING_REMINDERS);
    return {
      desired: new Map(soonest.map((reminder) => [reminder.session.id, reminder])),
      unresolvedIds,
    };
  }
  return { desired, unresolvedIds };
});

const reminderScheduled = ({ session, triggerAtMs, fireAtMs }: DesiredReminder, exactAlarms: boolean | null) =>
  notificationScheduled(
    'Session Reminder',
    `Session ${session.sessionNumber} ${session.platform} starts in 1 hour.`,
    new Date(fireAtMs),
    session.id,
    {
      id: session.id,
      meet: session.meet,
      sessionNumber: session.sessionNumber,
      platform: session.platform,
      weightClass: session.weightClass,
      startTime: session.startTime,
      weighInTime: session.weighInTime,
      date: session.date,
    },
    {
      kind: SESSION_REMINDER_KIND,
      triggerAtMs,
      fireAtMs,
      ...(exactAlarms === null ? {} : { exact: exactAlarms }),
    },
  );

const currentPolicy = Effect.fnUntraced(function* (isSubscribed: boolean | null, permissionGranted: ReminderSyncDeps['permissionGranted']) {
  const policy: RemindersPolicy = yield* reminderPreference.pipe(
    Effect.map((preference) => resolveRemindersPolicy(preference, isSubscribed)),
    Effect.catch(
      loggedAs(isSubscribed === false ? ('off' as const) : ('unknown' as const), 'Session reminders: preference unavailable', 'warn'),
    ),
  );
  if (policy === 'off' || !permissionGranted) return policy;
  const isGranted = yield* permissionGranted.pipe(
    bugsAsFailures,
    Effect.catch(loggedAs(null, 'Session reminders: permission unavailable', 'warn')),
  );
  if (isGranted === null) return 'unknown';
  return isGranted ? policy : 'off';
});

export const sessionRemindersSynced = Effect.fnUntraced(
  function* (sessions: readonly SavedSession[], isSubscribed: boolean | null, deps: ReminderSyncDeps = defaultReminderSyncDeps) {
    const policy = yield* currentPolicy(isSubscribed, deps.permissionGranted);
    const notifications = yield* scheduledNotifications;
    const scheduled = toScheduledReminders(notifications);
    const { desired, unresolvedIds } =
      policy === 'on'
        ? yield* desiredReminders(sessions, deps)
        : { desired: new Map<string, DesiredReminder>(), unresolvedIds: new Set<string>() };
    const exactAlarms = policy === 'on' && deps.exactAlarms ? yield* deps.exactAlarms : null;
    const armedIds = deps.armedReminders?.() ?? null;
    const limit = Platform.OS === 'ios'
      ? Math.min(MAX_PENDING_REMINDERS, IOS_NOTIFICATION_LIMIT - (notifications.length - scheduled.length))
      : MAX_PENDING_REMINDERS;
    const retained = scheduled.filter(({ id }) => unresolvedIds.has(id)).length;
    const ordered = [...desired.values()].sort((a, b) => a.triggerAtMs - b.triggerAtMs);
    let available = limit - retained;
    const plan = planReminderSync({
      policy,
      scheduled,
      savedIds: new Set(sessions.map((session) => session.id)),
      desired,
      unresolvedIds,
      exactAlarms,
      armedIds,
    });

    const occupied = new Set(scheduled.map(({ id }) => id));
    const reminderCancelled = (id: string) =>
      notificationCancelled(id).pipe(
        Effect.map(() => {
          occupied.delete(id);
          armedIds?.delete(id);
        }),
        Effect.catch((failure) => {
          available -= 1;
          return logged(`Session reminders: could not cancel ${id}`)(failure);
        }),
      );
    for (const id of plan.cancel) yield* reminderCancelled(id);
    while (ordered.length > Math.max(0, available)) {
      const { session } = ordered.pop()!;
      desired.delete(session.id);
      if (occupied.has(session.id)) yield* reminderCancelled(session.id);
    }
    for (const reminder of plan.schedule.sort((a, b) => a.triggerAtMs - b.triggerAtMs)) {
      const { id } = reminder.session;
      if (!desired.has(id)) continue;
      yield* reminderScheduled(reminder, exactAlarms).pipe(
        Effect.map((notificationId) => {
          if (notificationId) armedIds?.add(id);
        }),
        bugsAsFailures,
        Effect.catch(logged(`Session reminders: could not schedule ${id}`)),
      );
    }
  },
  (work) => work.pipe(bugsAsFailures, Effect.catch(logged('Session reminders: sync failed'))),
);

export interface ReminderSyncRunner {
  run(task: Effect.Effect<void>): Effect.Effect<void>;
}

export function createReminderSyncRunner(): ReminderSyncRunner {
  let drained: Deferred.Deferred<void> | null = null;
  let next: Effect.Effect<void> | null = null;

  const drain = Effect.fnUntraced(function* (done: Deferred.Deferred<void>) {
    while (next) {
      const task: Effect.Effect<void> = next;
      next = null;
      yield* task.pipe(bugsAsFailures, Effect.catch(logged('Session reminders: sync task failed')));
    }
    drained = null;
    yield* Deferred.succeed(done, undefined);
  });

  return {
    run: (task) =>
      Effect.suspend(() => {
        next = task;
        if (drained) return Deferred.await(drained);
        const done = Deferred.makeUnsafe<void>();
        drained = done;
        return Effect.forkDetach(drain(done), { startImmediately: true }).pipe(Effect.andThen(Deferred.await(done)));
      }),
  };
}
