export const SIGNAL_EXIT_CODES: Readonly<Partial<Record<NodeJS.Signals, number>>> = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 };

export const NOT_STARTED_EXIT_CODE = 127;

export const exitStatusOf = (code: number | null, signal: NodeJS.Signals | null): number =>
  (signal ? SIGNAL_EXIT_CODES[signal] : undefined) ?? code ?? 1;
