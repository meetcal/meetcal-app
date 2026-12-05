function isDev(): boolean {
  return typeof __DEV__ !== 'undefined' && __DEV__;
}

export function devLog(...args: unknown[]): void {
  if (isDev()) {
    console.log(...args);
  }
}

export function devWarn(...args: unknown[]): void {
  if (isDev()) {
    console.warn(...args);
  }
}

export function devInfo(...args: unknown[]): void {
  if (isDev()) {
    console.info(...args);
  }
}
