import { SUBSCRIPTION_UNCHECKED_MESSAGE, SUBSCRIPTION_UNCHECKED_TITLE } from '@/lib/subscription-unchecked';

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

export const MEETS_LOAD_FAILED_MESSAGE = "Couldn't load meets. Check your connection and try again.";

export type LoadFailureCopy = { title: string; message: string };

function midSentence(name: string): string {
  return name
    .split(' ')
    .map((word) => (word === word.toUpperCase() ? word : word.toLowerCase()))
    .join(' ');
}

export function loadFailureTitle(name: string): string {
  return `Couldn't Load the ${name}`;
}

export function loadFailureCopy(name: string, isOffline: boolean, error: string | null = null): LoadFailureCopy {
  if (isOffline) {
    return {
      title: "You're Offline",
      message: `The ${midSentence(name)} isn't saved on this device yet. Connect to the internet and try again.`,
    };
  }
  if (error === SUBSCRIPTION_UNCHECKED_MESSAGE) return { title: SUBSCRIPTION_UNCHECKED_TITLE, message: error };
  return {
    title: loadFailureTitle(name),
    message: 'Something went wrong while loading. Check your connection and try again.',
  };
}
