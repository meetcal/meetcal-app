import {
  startupTiming,
  type SplashHideReason,
  type StartupOutcome,
  type StartupTiming,
} from "@/lib/startup-timing";

export const SPLASH_HOLD_MAX_MS = 1500;

export type SplashHoldState = {
  elapsedMs: number;
  firstScreen: StartupOutcome | null;
  onScheduleRoute: boolean | null;
  overlayShown: boolean;
  holdMaxMs?: number;
};

export function splashHideReason(state: SplashHoldState): SplashHideReason | null {
  if (state.firstScreen === "other-route") return "other-route";
  if (state.firstScreen !== null) return "screen";
  if (state.overlayShown) return "overlay";
  if (state.onScheduleRoute === false) return "other-route";
  if (state.elapsedMs >= (state.holdMaxMs ?? SPLASH_HOLD_MAX_MS)) return "cap";
  return null;
}

export function isScheduleRoute(segments: readonly string[]): boolean | null {
  if (segments.length === 0) return null;
  return (
    segments[0] === "(tabs)" &&
    segments[1] === "(index)" &&
    segments.slice(2).every((segment) => segment === "index")
  );
}

export type SplashGateDeps<Handle = ReturnType<typeof setTimeout>> = {
  timing: StartupTiming;
  setTimer: (callback: () => void, ms: number) => Handle;
  clearTimer: (handle: Handle) => void;
  holdMaxMs?: number;
};

export type SplashGate = ReturnType<typeof createSplashGate>;

export function createSplashGate<Handle>(deps: SplashGateDeps<Handle>) {
  const holdMaxMs = deps.holdMaxMs ?? SPLASH_HOLD_MAX_MS;
  let armed = false;
  let hidden = false;
  let onScheduleRoute: boolean | null = null;
  let overlayShown = false;
  let capTimer: Handle | null = null;
  let unsubscribe: (() => void) | null = null;
  let hide: () => Promise<unknown> | unknown = () => undefined;

  function hideNow(reason: SplashHideReason) {
    if (hidden) return;
    hidden = true;
    if (capTimer !== null) {
      deps.clearTimer(capTimer);
      capTimer = null;
    }
    unsubscribe?.();
    unsubscribe = null;
    deps.timing.overrideFlags({ splashHideReason: reason });
    deps.timing.mark("splashHidden");
    try {
      void Promise.resolve(hide()).catch(() => undefined);
    } catch {
    }
  }

  function evaluate() {
    if (!armed || hidden) return;
    if (onScheduleRoute === false && deps.timing.outcome() === null) {
      deps.timing.firstScreen("other-route");
      return;
    }
    const reason = splashHideReason({
      elapsedMs: deps.timing.elapsed(),
      firstScreen: deps.timing.outcome(),
      onScheduleRoute,
      overlayShown,
      holdMaxMs,
    });
    if (reason) hideNow(reason);
  }

  return {
    arm(hideSplash: () => Promise<unknown> | unknown) {
      if (armed) return;
      armed = true;
      hide = hideSplash;
      unsubscribe = deps.timing.subscribe(evaluate);
      capTimer = deps.setTimer(() => {
        capTimer = null;
        hideNow("cap");
      }, Math.max(0, holdMaxMs - deps.timing.elapsed()));
      evaluate();
    },
    setRoute(isScheduleRoute: boolean) {
      onScheduleRoute = isScheduleRoute;
      evaluate();
    },
    showOverlay() {
      overlayShown = true;
      evaluate();
    },
    isHidden: () => hidden,
  };
}

export const splashGate = createSplashGate({
  timing: startupTiming,
  setTimer: (callback, ms) => setTimeout(callback, ms),
  clearTimer: (handle) => clearTimeout(handle),
});
