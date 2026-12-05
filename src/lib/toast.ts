export type ToastType = "success" | "error" | "info";

export interface ToastOptions {
  type: ToastType;
  message: string;
  duration?: number;
}

export interface ToastDelivery {
  alreadyAnnounced: boolean;
}

type ToastHandler = (options: ToastOptions, delivery?: ToastDelivery) => void;

const handlers: ToastHandler[] = [];

export function registerToastHandler(handler: ToastHandler): () => void {
  handlers.push(handler);
  return () => {
    const index = handlers.lastIndexOf(handler);
    if (index >= 0) handlers.splice(index, 1);
  };
}

export function handOffToast(options: ToastOptions, alreadyAnnounced: boolean): void {
  handlers[handlers.length - 1]?.(options, { alreadyAnnounced });
}

export const DEFAULT_TOAST_DURATION_MS = 3500;
export const ERROR_TOAST_DURATION_MS = 6000;
export const SCREEN_READER_MIN_TOAST_DURATION_MS = 10000;

export function toastDurationMs(options: ToastOptions, isScreenReaderEnabled: boolean): number {
  const base =
    options.duration ??
    (options.type === "error" ? ERROR_TOAST_DURATION_MS : DEFAULT_TOAST_DURATION_MS);
  return isScreenReaderEnabled ? Math.max(base, SCREEN_READER_MIN_TOAST_DURATION_MS) : base;
}

export function showToast(options: ToastOptions) {
  const handler = handlers[handlers.length - 1];
  if (handler) {
    handler(options);
  } else if (__DEV__) {
    console.warn("showToast called before ToastProvider was mounted");
  }
}
