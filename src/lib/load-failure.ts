export type LoadFailure = 'offline' | 'error';

export function emptyLoadFailure(input: {
  shownCount: number;
  hasNetwork: boolean;
  requestFailed: boolean;
}): LoadFailure | null {
  if (input.shownCount > 0) return null;
  if (!input.hasNetwork) return 'offline';
  return input.requestFailed ? 'error' : null;
}

export type LoadFailureCopy = { title: string; message: string };

export function loadFailureCopy(subject: string, isOffline: boolean): LoadFailureCopy {
  if (isOffline) {
    return {
      title: "You're offline",
      message: `The ${subject} isn't saved on this device yet. Connect to the internet and try again.`,
    };
  }
  return {
    title: `Couldn't load the ${subject}`,
    message: 'Something went wrong while loading. Check your connection and try again.',
  };
}
