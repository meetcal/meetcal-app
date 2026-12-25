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

export function loadFailureCopy(
  name: string,
  isOffline: boolean,
): { title: string; message: string } {
  if (isOffline) {
    return {
      title: "You're Offline",
      message: `The ${name.toLowerCase()} isn't saved on this device yet. Connect to the internet and try again.`,
    };
  }
  return {
    title: `Couldn't Load the ${name}`,
    message: 'Something went wrong while loading. Check your connection and try again.',
  };
}
