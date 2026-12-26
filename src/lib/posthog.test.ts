type Options = { before_send: (event: unknown) => unknown };

const mockClient = jest.fn((_key: string, _options: Options) => ({ ready: async () => undefined, capture: jest.fn() }));
jest.mock('posthog-react-native', () => ({ __esModule: true, default: mockClient }));
jest.mock('expo-constants', () => ({ __esModule: true, default: { expoConfig: { version: '1.0.0' } } }));

describe('the analytics client', () => {
  it('sends the link that opened the app without its query, which can hold a name', () => {
    jest.isolateModules(() => {
      jest.requireActual('./posthog');
    });
    const clean = mockClient.mock.calls[0]?.[1].before_send;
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
