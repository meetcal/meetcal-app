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

type ShownToast = { options: ToastOptions; alreadyAnnounced: boolean };

type TakeShownToast = () => ShownToast | null;

type ToastSurface = { show: ToastHandler; takeShown: TakeShownToast };

const surfaces: ToastSurface[] = [];

const moveToTopSurface = (shown: ShownToast | null | undefined) => {
  if (shown) surfaces.at(-1)?.show(shown.options, { alreadyAnnounced: shown.alreadyAnnounced });
};

export function registerToastHandler(show: ToastHandler, takeShown: TakeShownToast = () => null): () => void {
  const surface = { show, takeShown };
  const shownBelow = surfaces.at(-1)?.takeShown();
  surfaces.push(surface);
  moveToTopSurface(shownBelow);
  return () => {
    const index = surfaces.lastIndexOf(surface);
    if (index < 0) return;
    surfaces.splice(index, 1);
    moveToTopSurface(surface.takeShown());
  };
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
  const surface = surfaces.at(-1);
  if (surface) {
    surface.show(options);
  } else if (__DEV__) {
    console.warn("showToast called before ToastProvider was mounted");
  }
}
