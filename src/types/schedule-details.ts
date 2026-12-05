import { MeetName } from "@/data/types/meet";
import { Schedule } from "./schedule";

export interface SessionPlatformsSummary {
  number: number;
  platforms: SessionPlatformDetails[];
}

export interface SessionPlatformDetails {
  platform: string;
  platformStartTime?: string;
  platformWeighInTime?: string;
  weightClass?: string;
}

export interface HeaderSectionProps {
  sessionNumber: string;
  platform: string;
  weightClass: string;
  startTime: string;
  meet: MeetName;
  currentSchedule: Schedule;
  sessionId: string;
  sessionDate: string;
  sessionWeightClass: string;
  platformStartTime: string;
  platformWeighInTime: string;
  sessionFullDate: string;
  athleteName?: string;
}

export interface SessionAthlete {
  memberId: string;
  name: string;
  age: number;
  club: string;
  entryTotal: number;
  weightClass: string;
};