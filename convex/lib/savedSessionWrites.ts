import { MAX_SAVED_SESSION_DEVICE_LEN } from './requestLimits';

export type WriteRevision = {
  device: string;
  rev: number;
  ackThrough?: number;
};

export function readWriteRevision(args: { device?: unknown; rev?: unknown; ackThrough?: unknown }): WriteRevision | string | undefined {
  const { device, rev, ackThrough } = args;
  if (device == null && rev == null && ackThrough === undefined) return undefined;
  if (device == null || rev == null) return 'device and rev must be sent together';
  if (typeof device !== 'string' || device.trim() === '') return 'device is required';
  if (Array.from(device).length > MAX_SAVED_SESSION_DEVICE_LEN) return 'device too long';
  if (typeof rev !== 'number' || !Number.isSafeInteger(rev) || rev < 1) return 'rev must be a whole number from 1';
  if (ackThrough === undefined) return { device, rev };
  if (typeof ackThrough !== 'number' || !Number.isSafeInteger(ackThrough) || ackThrough < 0 || ackThrough >= rev) {
    return 'ackThrough must be a nonnegative whole number below rev';
  }
  return { device, rev, ackThrough };
}
