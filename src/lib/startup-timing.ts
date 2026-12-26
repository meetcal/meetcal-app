export const STARTUP_TIMING_EVENT = "startup_timing";
export const STARTUP_TIMING_MAX_WAIT_MS = 30_000;

export type StartupMark =
  | "splashHidden"
  | "meetsPaintedFromCache"
  | "schedulePaintedFromCache"
  | "firstScheduleContent"
  | "firstScreen";

export type StartupOutcome =
  | "schedule"
  | "empty-schedule"
  | "no-meet"
  | "error"
  | "onboarding"
  | "other-route";

export type SplashHideReason =
  | "screen"
  | "other-route"
  | "overlay"
  | "cap";

export type StartupFlags = {
  meetsCacheHit?: boolean;
  scheduleCacheHit?: boolean;
  neededMeetLookup?: boolean;
  nativeTabs?: boolean;
  platform?: string;
  updateLaunch?: boolean;
  appStateAtStart?: string;
  backgrounded?: boolean;
  splashHideReason?: SplashHideReason;
  deviceModel?: string | null;
  deviceMemoryMb?: number | null;
  networkType?: string;
};

export type StartupTimingProperties = Record<string, string | number | boolean | null>;

export type StartupTimingDeps<Handle = ReturnType<typeof setTimeout>> = {
  now: () => number;
  setTimer: (callback: () => void, ms: number) => Handle;
  clearTimer: (handle: Handle) => void;
};

export type StartupTiming = ReturnType<typeof createStartupTiming>;

const MARK_PROPERTIES: Record<StartupMark, string> = {
  splashHidden: "splash_hidden_ms",
  meetsPaintedFromCache: "meets_cached_ms",
  schedulePaintedFromCache: "schedule_cached_ms",
  firstScheduleContent: "schedule_content_ms",
  firstScreen: "first_screen_ms",
};

const FLAG_PROPERTIES: Record<keyof StartupFlags, string> = {
  meetsCacheHit: "meets_cache_hit",
  scheduleCacheHit: "schedule_cache_hit",
  neededMeetLookup: "needed_meet_lookup",
  nativeTabs: "native_tabs",
  platform: "platform",
  updateLaunch: "update_launch",
  appStateAtStart: "app_state_at_start",
  backgrounded: "backgrounded",
  splashHideReason: "splash_hide_reason",
  deviceModel: "device_model",
  deviceMemoryMb: "device_memory_mb",
  networkType: "network_type",
};

function isStartupMark(key: string): key is StartupMark {
  return key in MARK_PROPERTIES;
}

function isStartupFlag(key: string): key is keyof StartupFlags {
  return key in FLAG_PROPERTIES;
}

const STARTUP_MARKS = Object.keys(MARK_PROPERTIES).filter(isStartupMark);
const STARTUP_FLAGS = Object.keys(FLAG_PROPERTIES).filter(isStartupFlag);

export function createStartupTiming<Handle>(deps: StartupTimingDeps<Handle>) {
  const origin = deps.now();
  const marks: Partial<Record<StartupMark, number>> = {};
  const flags: StartupFlags = {};
  let outcome: StartupOutcome | null = null;
  let send: ((event: string, properties: StartupTimingProperties) => void) | null = null;
  let sent = false;
  let capTimer: Handle | null = null;
  const listeners = new Set<() => void>();
  const screenWaiters: (() => void)[] = [];

  const elapsed = () => Math.max(0, Math.round(deps.now() - origin));

  const notify = () => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch (error) {
        console.warn("[startup] listener failed", error);
      }
    }
  };

  const isComplete = () => marks.splashHidden !== undefined && marks.firstScreen !== undefined;

  function properties(): StartupTimingProperties {
    const props: StartupTimingProperties = {
      outcome,
      complete: isComplete(),
      reported_at_ms: elapsed(),
    };
    for (const mark of STARTUP_MARKS) {
      props[MARK_PROPERTIES[mark]] = marks[mark] ?? null;
    }
    for (const flag of STARTUP_FLAGS) {
      const name = FLAG_PROPERTIES[flag];
      const value = flags[flag];
      props[name] = value === undefined ? null : value;
    }
    return props;
  }

  function flush() {
    if (sent || !send) return;
    sent = true;
    if (capTimer !== null) {
      deps.clearTimer(capTimer);
      capTimer = null;
    }
    try {
      send(STARTUP_TIMING_EVENT, properties());
    } catch (error) {
      console.warn("[startup] failed to send startup timing", error);
    }
  }

  function maybeFlush() {
    if (isComplete()) flush();
  }

  return {
    elapsed,
    begin(
      sender: (event: string, properties: StartupTimingProperties) => void,
      maxWaitMs: number = STARTUP_TIMING_MAX_WAIT_MS,
    ) {
      if (send) return;
      send = sender;
      capTimer = deps.setTimer(() => {
        capTimer = null;
        flush();
      }, Math.max(0, maxWaitMs - elapsed()));
      maybeFlush();
    },
    mark(name: StartupMark) {
      if (sent || marks[name] !== undefined) return;
      marks[name] = elapsed();
      if (name === "splashHidden") notify();
      maybeFlush();
    },
    setFlags(next: StartupFlags) {
      if (sent) return;
      for (const key of STARTUP_FLAGS) {
        if (next[key] === undefined || flags[key] !== undefined) continue;
        Object.assign(flags, { [key]: next[key] });
      }
    },
    overrideFlags(next: StartupFlags) {
      if (sent) return;
      Object.assign(flags, next);
    },
    firstScreen(result: StartupOutcome) {
      if (outcome !== null) return;
      outcome = result;
      if (!sent) marks.firstScreen = elapsed();
      for (const resolve of screenWaiters.splice(0)) resolve();
      notify();
      maybeFlush();
    },
    outcome: () => outcome,
    whenFirstScreen(): Promise<void> {
      if (outcome !== null) return Promise.resolve();
      return new Promise<void>((resolve) => {
        screenWaiters.push(resolve);
      });
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    hasMark: (name: StartupMark) => marks[name] !== undefined,
    isSent: () => sent,
    properties,
  };
}

export type ScheduleScreenState = {
  onboardingShowing: boolean;
  meetsLoading: boolean;
  resolvingStoredMeet: boolean;
  hasMeet: boolean;
  scheduleLoading: boolean;
  changingMeet: boolean;
  scheduleDays: number;
  loadFailed: boolean;
};

export function scheduleScreenOutcome(state: ScheduleScreenState): StartupOutcome | "pending" {
  if (state.onboardingShowing) return "onboarding";
  if (state.meetsLoading) return "pending";
  if (!state.hasMeet) {
    if (state.resolvingStoredMeet) return "pending";
    return state.loadFailed ? "error" : "no-meet";
  }
  if ((state.scheduleLoading && state.scheduleDays === 0) || state.changingMeet) return "pending";
  if (state.scheduleDays > 0) return "schedule";
  return state.loadFailed ? "error" : "empty-schedule";
}

function monotonicNow(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

export const startupTiming = createStartupTiming({
  now: monotonicNow,
  setTimer: (callback, ms) => setTimeout(callback, ms),
  clearTimer: (handle) => clearTimeout(handle),
});
