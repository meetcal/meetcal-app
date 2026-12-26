import * as Crypto from 'expo-crypto';

const DEVICE_ID = /^[A-Za-z0-9_-]{8,64}$/;

export function isDeviceId(value: unknown): value is string {
  return typeof value === 'string' && DEVICE_ID.test(value);
}

export function newDeviceId(): string {
  try {
    const id: unknown = Crypto.randomUUID();
    if (isDeviceId(id)) return id;
  } catch {
  }
  let id = '';
  for (let i = 0; i < 4; i += 1) {
    id += Math.floor(Math.random() * 0x1_0000_0000)
      .toString(16)
      .padStart(8, '0');
  }
  return id;
}
