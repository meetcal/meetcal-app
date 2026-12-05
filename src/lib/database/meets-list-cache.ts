import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Meet } from '@/data/types/meet';
import { isValidTimeZone } from '@/utils/timezone';

export const MEETS_LIST_CACHE_KEY = '@meets_list_cache_v1';

function isCachedMeet(value: unknown): value is Meet {
  if (!value || typeof value !== 'object') return false;
  const meet = value as Partial<Meet>;
  return (
    typeof meet.name === 'string' &&
    meet.name.length > 0 &&
    typeof meet.dates === 'object' &&
    meet.dates !== null &&
    typeof meet.dates.start === 'string' &&
    typeof meet.dates.end === 'string' &&
    typeof meet.time === 'object' &&
    meet.time !== null &&
    isValidTimeZone(meet.time.timeZoneIdentifier)
  );
}

export async function getCachedMeets(): Promise<Meet[]> {
  try {
    const cached = await AsyncStorage.getItem(MEETS_LIST_CACHE_KEY);
    if (!cached) return [];
    const parsed: unknown = JSON.parse(cached);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isCachedMeet);
  } catch (error) {
    console.error('Error reading cached meets list:', error);
    return [];
  }
}

export async function setCachedMeets(meets: Meet[]): Promise<void> {
  try {
    await AsyncStorage.setItem(MEETS_LIST_CACHE_KEY, JSON.stringify(meets));
  } catch (error) {
    console.error('Error saving cached meets list:', error);
  }
}

export async function getCachedMeetByName(name: string): Promise<Meet | null> {
  const cached = await getCachedMeets();
  return cached.find((meet) => meet.name === name) ?? null;
}
