import type * as Effect from "effect/Effect";
import type { MeetsListState } from "@/lib/meets-list-state";
import type { Platform as PlatformName } from '@/data/types/athletes';

export type PlatformSlot = {
  platform: PlatformName;
  weightClass: string;
  platformStartTime?: string;
  platformWeighInTime?: string;
};

export type Session = {
  id: string;
  number: number;
  startTime: string;
  weighInTime: string;
  platforms: PlatformSlot[];
};

export type DaySchedule = {
  date: string;
  fullDate: string;
  sessions: Session[];
};

export type Schedule = DaySchedule[]; 

export interface DayViewProps {
  day: DaySchedule;
  timeZone: string;
  meet: string;
  onRefresh: () => void;
  refreshing: boolean;
}

export interface SelectableMeet {
  id: string;
  name: string;
  dates?: {
    start: string;
    end?: string;
  };
}

export interface MeetSelectionModalProps {
  visible: boolean;
  onClose: () => void;
  meets: SelectableMeet[];
  selectedMeet: string | null;
  onSelectMeet: (meetName: string) => Effect.Effect<void>;
  onRefresh: () => void;
  isRefreshing: boolean;
  meetsState: MeetsListState;
}

export interface OnboardingViewProps {
  visible: boolean;
  onComplete: () => void;
}

export interface PageIndicatorProps {
  count: number;
  currentPage: number;
  onPageChange?: (page: number) => void;
}

export interface ScheduleSkeletonProps {
  label?: string;
}

export interface SessionViewProps {
  session: Session;
  timeZone: string;
  meet: string;
}
