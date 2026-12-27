import * as Effect from 'effect/Effect';

import type { Meet, MeetName } from '@/data/types/meet';
import { removeStored, storedText, storeJson, storeText } from '@/lib/device-storage';

const SELECTED_MEET_KEY = '@selected_meet';
const SELECTED_MEET_DETAILS_KEY = '@selected_meet_details';

export const storedMeetName = storedText(SELECTED_MEET_KEY);

export const storedMeetDetails = storedText(SELECTED_MEET_DETAILS_KEY);

export const meetDetailsStored = (meet: Meet) => storeJson(SELECTED_MEET_DETAILS_KEY, meet);

const meetNameStored = (name: MeetName) => storeText(SELECTED_MEET_KEY, name);

export const listedMeetStored = (name: MeetName) =>
  meetNameStored(name).pipe(Effect.andThen(removeStored(SELECTED_MEET_DETAILS_KEY)));

export const unlistedMeetStored = (name: MeetName, details: Meet) =>
  meetNameStored(name).pipe(Effect.andThen(meetDetailsStored(details)));

export const storedMeetForgotten = removeStored(SELECTED_MEET_KEY, SELECTED_MEET_DETAILS_KEY);
