import { fetch as fetchNetInfo } from '@react-native-community/netinfo';

import { currentNetworkType, networkTypeOf } from '@/lib/device-facts';
import { promised } from '@/test-support/promising';

describe('networkTypeOf', () => {
  it.each([
    [{ type: 'wifi', isConnected: true, details: {} }, 'wifi'],
    [{ type: 'cellular', isConnected: true, details: { cellularGeneration: '3g' } }, 'cellular-3g'],
    [{ type: 'cellular', isConnected: true, details: { cellularGeneration: null } }, 'cellular'],
    [{ type: 'cellular', isConnected: true, details: null }, 'cellular'],
    [{ type: 'wifi', isConnected: false, details: null }, 'none'],
    [{ type: 'unknown', isConnected: null, details: null }, 'unknown'],
  ])('%j is %s', (state, expected) => {
    expect(networkTypeOf(state as never)).toBe(expected);
  });
});

describe('currentNetworkType', () => {
  it('is the type the device reports, and unknown when it cannot say', async () => {
    jest.mocked(fetchNetInfo).mockResolvedValueOnce({ type: 'cellular', isConnected: true, details: { cellularGeneration: '5g' } } as never);
    await expect(promised(currentNetworkType)).resolves.toBe('cellular-5g');

    jest.mocked(fetchNetInfo).mockRejectedValueOnce(new Error('no radio'));
    await expect(promised(currentNetworkType)).resolves.toBe('unknown');

    jest.mocked(fetchNetInfo).mockResolvedValueOnce(undefined as never);
    await expect(promised(currentNetworkType)).resolves.toBe('unknown');
  });
});
