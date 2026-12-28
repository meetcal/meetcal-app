import { RegistryContext } from "@effect/atom-react/RegistryContext";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import { AtomRegistry } from "effect/reactivity/AtomRegistry";
import { useCallback, useContext, useRef } from "react";

type Work = Effect.Effect<void, never, AtomRegistry>;

export function useLatestRun() {
  const registry = useContext(RegistryContext);
  const latest = useRef<Fiber.Fiber<void> | null>(null);

  const stop = useCallback(() => {
    latest.current?.interruptUnsafe();
    latest.current = null;
  }, []);

  const asLatest = useCallback(
    (work: Work): Effect.Effect<void> =>
      Effect.suspend(() => {
        stop();
        const started = Effect.runFork(work.pipe(Effect.provideService(AtomRegistry, registry)));
        latest.current = started;
        return Fiber.await(started).pipe(
          Effect.flatMap((exit) => (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause) ? Effect.failCause(exit.cause) : Effect.void)),
        );
      }),
    [registry, stop],
  );

  const run = useCallback((work: Work): void => void Effect.runPromise(asLatest(work)), [asLatest]);

  return { run, asLatest, stop };
}
