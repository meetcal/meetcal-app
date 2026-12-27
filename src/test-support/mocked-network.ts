import * as Effect from 'effect/Effect';

export const mockIsNetworkAvailable = jest.fn(async (): Promise<boolean | null> => true);

export const networkObserved = Effect.promise(() => mockIsNetworkAvailable());
export const networkAvailable = Effect.map(networkObserved, (online) => online !== false);
export const networkConfirmed = Effect.map(networkObserved, (online) => online === true);
export const retryPendingAccountChecks = jest.fn();
export const onNetworkResolved = jest.fn((_retry: () => void, _previous?: boolean | null) => () => {});
export const onReconnect = jest.fn(() => () => {});
export const watchNetworkStatus = jest.fn(() => () => {});
