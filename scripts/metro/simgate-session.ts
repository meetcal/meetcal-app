const DEFAULT_METRO_PORT = 8081;

export const sessionPort = (env: Record<string, string | undefined>): number => {
  const port = Number(env.SIMGATE_PORT ?? DEFAULT_METRO_PORT);
  if (!Number.isSafeInteger(port) || port <= 0 || port > 65_535) {
    throw new Error(`SIMGATE_PORT must be a TCP port, got "${env.SIMGATE_PORT}"`);
  }
  return port;
};

export const maestroArgsFor = (appId: string, flows: string[], udid: string | undefined): string[] => [
  ...(udid ? ['--device', udid] : []),
  'test',
  '-e',
  `APP_ID=${appId}`,
  ...flows,
];
