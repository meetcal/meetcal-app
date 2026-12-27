import * as Effect from 'effect/Effect';

export const mockIsNetworkAvailable = jest.fn(async () => true);

export const networkAvailable = Effect.promise(() => mockIsNetworkAvailable());
export const onReconnect = jest.fn(() => () => {});
export const watchNetworkStatus = jest.fn(() => () => {});
