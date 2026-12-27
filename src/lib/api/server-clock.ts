import * as Effect from 'effect/Effect';

import { settledWithin } from '@/lib/api/network-policy';
import { callApi, type ApiCall } from '@/lib/api/transport';

export type ServerClockSample = {
  skewMs: number;
  sampledAt: number;
};

export const MAX_PLAUSIBLE_CLOCK_SKEW_MS = 15 * 60 * 1000;
export const SERVER_CLOCK_RESAMPLE_MS = 10 * 60 * 1000;
export const SERVER_CLOCK_DECISION_GRACE_MS = 2000;
const SERVER_CLOCK_SAMPLE_TIMEOUT_MS = 10000;
const MAX_CLOCK_SAMPLE_ROUND_TRIP_MS = 5000;

export const SERVER_CLOCK_CALL: ApiCall = { path: '/clock', fn: 'system:ping', kind: 'clock', args: {} };

let serverClockSample: ServerClockSample | null = null;
let serverClockInFlight: Promise<void> | null = null;

const sampled = Effect.gen(function* () {
  const sentAt = Date.now();
  const serverNow = yield* Effect.tryPromise(() => callApi(SERVER_CLOCK_CALL));
  if (typeof serverNow !== 'number' || !Number.isFinite(serverNow)) return;
  const receivedAt = Date.now();
  if (receivedAt - sentAt > MAX_CLOCK_SAMPLE_ROUND_TRIP_MS) return;
  const roundTripMidpoint = (sentAt + receivedAt) / 2;
  serverClockSample = { skewMs: serverNow - roundTripMidpoint, sampledAt: receivedAt };
}).pipe(Effect.timeoutOption(SERVER_CLOCK_SAMPLE_TIMEOUT_MS), Effect.ignore);

function sampleServerClock(): Promise<void> {
  serverClockInFlight ??= Effect.runPromise(sampled).finally(() => {
    serverClockInFlight = null;
  });
  return serverClockInFlight;
}

export function sampleServerClockWhenStale(): void {
  const isStale =
    serverClockSample === null || Date.now() - serverClockSample.sampledAt > SERVER_CLOCK_RESAMPLE_MS;
  if (isStale) void sampleServerClock();
}

export const serverClockRefreshed: Effect.Effect<ServerClockSample | null> = Effect.promise(sampleServerClock).pipe(
  Effect.map(() => serverClockSample),
);

export const awaitServerClock = (maxWaitMs: number = SERVER_CLOCK_DECISION_GRACE_MS): Effect.Effect<ServerClockSample | null> =>
  Effect.suspend(() => (serverClockSample ? Effect.void : settledWithin(sampleServerClock, maxWaitMs))).pipe(
    Effect.map(() => serverClockSample),
  );

export function getServerClockSample(): ServerClockSample | null {
  return serverClockSample;
}

export function getTrustedNow(): Date | null {
  if (!serverClockSample) return null;
  return new Date(Date.now() + serverClockSample.skewMs);
}

export function resetServerClockForTests(): void {
  serverClockSample = null;
  serverClockInFlight = null;
}
