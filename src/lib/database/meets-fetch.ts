import { Meet } from '@/data/types/meet';
import { isNetworkAvailable } from '@/lib/networkUtils';
import { fetchApiMeetByName } from '@/lib/api/meets-api';
import { getCachedMeetByName, getCachedMeets } from './meets-list-cache';
import { devLog } from '@/lib/logger';

export async function fetchMeetByName(name: string): Promise<Meet | null> {
  try {
    const cachedMeet = await getCachedMeetByName(name);
    if (cachedMeet) return cachedMeet;

    const hasNetwork = await isNetworkAvailable();
    if (!hasNetwork) return null;

    const actualMeet = await fetchApiMeetByName(name);

    if (!actualMeet) {
      devLog('No meet found with name:', name);
      return null;
    }

    return actualMeet;
  } catch (error) {
    console.error('Error in fetchMeetByName:', error);
    const cached = await getCachedMeets();
    return cached.find(meet => meet.name === name) ?? null;
  }
}
