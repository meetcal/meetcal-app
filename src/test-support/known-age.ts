import { deviceAgeKnown, signedInAccountIs } from '@/lib/known-age';

export function forgetKnownAge(): void {
  deviceAgeKnown(null);
  signedInAccountIs(null);
}
