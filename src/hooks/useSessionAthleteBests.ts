import { useAtomValue } from "@effect/atom-react/Hooks";
import { useEffect, useRef, useState } from "react";

import type { AthleteBests, LiftResult } from "@/data/types/athletes";
import { useLatestRun } from "@/hooks/useLatestRun";
import { devInfo } from "@/lib/logger";
import { sessionBests, type SessionKey } from "@/lib/session-bests";

export function useSessionAthletesReadyLog(
  { meetId, sessionNumber, platform }: SessionKey,
  isLoading: boolean,
  athleteCount: number,
): void {
  const loadStartedAtRef = useRef(performance.now());
  const loggedLoadRef = useRef(false);

  useEffect(() => {
    loadStartedAtRef.current = performance.now();
    loggedLoadRef.current = false;
  }, [meetId, platform, sessionNumber]);

  useEffect(() => {
    if (!__DEV__ || loggedLoadRef.current || isLoading) {
      return;
    }
    if (athleteCount === 0) {
      return;
    }

    loggedLoadRef.current = true;
    const elapsedMs = Math.round(performance.now() - loadStartedAtRef.current);
    devInfo("[perf] session athletes ready", {
      elapsedMs,
      meetId,
      sessionNumber,
      platform,
      athleteCount,
    });
  }, [isLoading, meetId, platform, athleteCount, sessionNumber]);
}

export function useSessionAthleteBests(
  { meetId, sessionNumber, platform }: SessionKey,
  sessionAthletes: readonly LiftResult[],
  isSubscribed: boolean,
): Record<string, AthleteBests> {
  const [session] = useState(sessionBests);
  const { bests } = useAtomValue(session.view);
  const { run, stop } = useLatestRun();

  useEffect(() => {
    const names = isSubscribed ? sessionAthletes.map(({ name }) => name) : [];
    void run(session.loaded({ meetId, sessionNumber, platform }, names));
    return stop;
  }, [isSubscribed, meetId, platform, run, session, sessionAthletes, sessionNumber, stop]);

  return bests;
}
