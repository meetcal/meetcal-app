import { RegistryContext } from "@effect/atom-react/RegistryContext";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import { AtomRegistry } from "effect/reactivity/AtomRegistry";
import { useCallback, useContext, useRef } from "react";

type Run = {
  run: (work: Effect.Effect<void, never, AtomRegistry>) => Promise<void>;
  stop: () => void;
};

export function useLatestRun(): Run {
  const registry = useContext(RegistryContext);
  const latest = useRef<Fiber.Fiber<void> | null>(null);

  const stop = useCallback(() => {
    latest.current?.interruptUnsafe();
    latest.current = null;
  }, []);

  const run = useCallback(
    async (work: Effect.Effect<void, never, AtomRegistry>) => {
      stop();
      const started = Effect.runFork(work.pipe(Effect.provideService(AtomRegistry, registry)));
      latest.current = started;
      const exit = await Effect.runPromise(Fiber.await(started));
      if (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)) throw Cause.squash(exit.cause);
    },
    [registry, stop],
  );

  return { run, stop };
}
