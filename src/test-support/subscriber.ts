import { setAccessPassSource } from '@/lib/api/premium-queries';

export const SUBSCRIBER_PASS = 'subscriber-pass';

export function subscribeTestUser(): void {
  setAccessPassSource(async () => ({ pass: SUBSCRIBER_PASS, rotatesAt: Date.now() + 24 * 60 * 60 * 1000 }));
}
