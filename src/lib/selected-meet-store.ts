import AsyncStorage from '@react-native-async-storage/async-storage';

import type { Meet, MeetName } from '@/data/types/meet';

const SELECTED_MEET_KEY = '@selected_meet';
const SELECTED_MEET_DETAILS_KEY = '@selected_meet_details';

export function readStoredMeetName(): Promise<MeetName | null> {
  return AsyncStorage.getItem(SELECTED_MEET_KEY);
}

export function readStoredMeetDetails(): Promise<string | null> {
  return AsyncStorage.getItem(SELECTED_MEET_DETAILS_KEY);
}

export async function storeMeetDetails(meet: Meet): Promise<void> {
  await AsyncStorage.setItem(SELECTED_MEET_DETAILS_KEY, JSON.stringify(meet));
}

export async function storeListedMeet(name: MeetName): Promise<void> {
  await AsyncStorage.setItem(SELECTED_MEET_KEY, name);
  await AsyncStorage.removeItem(SELECTED_MEET_DETAILS_KEY);
}

export async function storeUnlistedMeet(name: MeetName, details: Meet): Promise<void> {
  await AsyncStorage.setItem(SELECTED_MEET_KEY, name);
  await storeMeetDetails(details);
}

export async function forgetStoredMeet(): Promise<void> {
  await AsyncStorage.removeMany([SELECTED_MEET_KEY, SELECTED_MEET_DETAILS_KEY]);
}
