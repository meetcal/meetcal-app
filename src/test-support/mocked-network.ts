import * as Effect from 'effect/Effect';

export const mockIsNetworkAvailable = jest.fn(async (): Promise<boolean | null> => true);

const status = Effect.promise(() => mockIsNetworkAvailable());
export const networkAvailable = Effect.map(status, (online) => online !== false);
export const networkConfirmed = Effect.map(status, (online) => online === true);
export const onNetworkConfirmed = jest.fn((_retry: () => void) => () => {});
export const onReconnect = jest.fn(() => () => {});
export const watchNetworkStatus = jest.fn(() => () => {});
