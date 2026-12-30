import { promised } from '@/test-support/promising';
import { deferred, flushPromises } from '@/test-support/async';

type Options = { before_send: (event: unknown) => unknown };

const mockReady = jest.fn(async (): Promise<void> => undefined);
const mockCapture = jest.fn();
const mockClient = jest.fn((_key: string, _options: Options) => ({ ready: () => mockReady(), capture: mockCapture }));
jest.mock('posthog-react-native', () => ({ __esModule: true, default: mockClient }));
jest.mock('expo-constants', () => ({ __esModule: true, default: { expoConfig: { version: '1.0.0' } } }));

describe('the analytics client', () => {
  it('sends the link that opened the app without its query, which can hold a name', () => {
    jest.isolateModules(() => {
      jest.requireActual<typeof import('./known-age')>('./known-age').signedInAccountIs(null);
      jest.requireActual('./posthog');
    });
    const clean = mockClient.mock.calls.at(-1)?.[1].before_send;
    expect(
      clean?.({
        event: 'Application Opened',
        properties: { url: 'meetcal:///shared-screens/athlete-results?name=Jane+Doe#top', from_background: false, club: 'Who? Barbell' },
      }),
    ).toEqual({
      event: 'Application Opened',
      properties: { url: 'meetcal:///shared-screens/athlete-results', from_background: false, club: 'Who? Barbell' },
    });
    expect(clean?.(null)).toBeNull();
  });
});

describe('capturedOnceReady', () => {
  const { capturedOnceReady } = jest.requireActual<typeof import('./posthog')>('./posthog');

  beforeEach(() => mockCapture.mockClear());

  it('holds the event until the client is ready', async () => {
    const ready = deferred();
    mockReady.mockReturnValueOnce(ready.promise);
    const captured = promised(capturedOnceReady('startup_timing', { complete: true }));
    await flushPromises();
    expect(mockCapture).not.toHaveBeenCalled();

    ready.resolve();
    await captured;
    expect(mockCapture).toHaveBeenCalledWith('startup_timing', { complete: true });
  });

  it('fails without an event when the client never starts', async () => {
    const refusal = new Error('storage');
    mockReady.mockRejectedValueOnce(refusal);
    await expect(promised(capturedOnceReady('startup_timing'))).rejects.toBe(refusal);
    expect(mockCapture).not.toHaveBeenCalled();
  });
});
