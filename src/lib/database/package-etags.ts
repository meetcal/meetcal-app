import { isRecord } from '@/lib/is-record';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { MeetName } from '@/data/types/meet';
import { createWriteChain } from '@/lib/data/write-chain';

export const PACKAGE_ETAG_STORAGE_KEY = '@meet_package_etag_v1';

function parsePackageEtags(raw: string): Record<string, string> {
  const etags: Record<string, string> = {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return etags;
    for (const [meet, etag] of Object.entries(parsed)) {
      if (typeof etag === 'string' && etag.length > 0) etags[meet] = etag;
    }
  } catch (error) {
    console.error('Stored package etags are not valid JSON:', error);
  }
  return etags;
}

export async function readStoredPackageEtags(): Promise<Record<string, string>> {
  const raw = await AsyncStorage.getItem(PACKAGE_ETAG_STORAGE_KEY);
  return raw ? parsePackageEtags(raw) : {};
}

async function readPackageEtags(): Promise<Record<string, string>> {
  try {
    return await readStoredPackageEtags();
  } catch (error) {
    console.error('Error reading package etags:', error);
    return {};
  }
}

async function writePackageEtags(etags: Record<string, string>): Promise<void> {
  try {
    await AsyncStorage.setItem(PACKAGE_ETAG_STORAGE_KEY, JSON.stringify(etags));
  } catch (error) {
    console.error('Error saving package etags:', error);
  }
}

export async function getStoredPackageEtag(meet: MeetName): Promise<string | null> {
  const etags = await readPackageEtags();
  const etag = etags[meet];
  return typeof etag === 'string' && etag.length > 0 ? etag : null;
}

const packageEtagWrites = createWriteChain();

export async function savePackageEtag(meet: MeetName, etag: string | null): Promise<void> {
  await packageEtagWrites(async () => {
    let etags: Record<string, string>;
    try {
      etags = await readStoredPackageEtags();
    } catch (error) {
      console.error('Could not read the package etags before changing one:', error);
      if (!etag) await AsyncStorage.removeItem(PACKAGE_ETAG_STORAGE_KEY);
      return;
    }
    if (etag) {
      etags[meet] = etag;
    } else {
      delete etags[meet];
    }
    await writePackageEtags(etags);
  });
}

export async function clearPackageEtag(meet: MeetName): Promise<void> {
  await savePackageEtag(meet, null);
}

export async function clearAllPackageEtags(): Promise<void> {
  await packageEtagWrites(() => AsyncStorage.removeItem(PACKAGE_ETAG_STORAGE_KEY));
}
